using System.Collections.Concurrent;
using Microsoft.Extensions.Options;

namespace BF2WebAdmin.Server.Replays;

/// <summary>Configuration section "Replays".</summary>
public sealed class ReplaySettings
{
    /// <summary>Where the files go, a folder per month. Relative to the working directory; in a container it belongs on a volume.</summary>
    public string Directory { get; set; } = "Replays";

    /// <summary>Record every 2v2 match on its own.</summary>
    public bool AutoRecord { get; set; } = true;

    /// <summary>Delete replays older than this many days; 0 keeps them.</summary>
    public int MaxAgeDays { get; set; }

    /// <summary>Delete the oldest replays when all together are larger than this many megabytes; 0 is no limit.</summary>
    public int MaxTotalMegabytes { get; set; }

    /// <summary>A manual recording that nobody stops ends after this many minutes.</summary>
    public int MaxManualMinutes { get; set; } = 240;
}

/// <summary>
/// How much of a replay that runs may be watched when everything stays back a while (docs/replays.md, "Watching live").
/// </summary>
/// <param name="SizeBytes">The file up to here, whole chunks; 0 while there is nothing old enough. It only grows.</param>
/// <param name="EndTick">The last tick in it.</param>
/// <param name="AgeSeconds">How long ago that tick was written.</param>
/// <param name="BehindSeconds">Played this far behind now, it always has the next piece in time.</param>
/// <param name="NextSeconds">Until there should be more, 0 when it is all there.</param>
/// <param name="Ended">The recording is over and this is all of it.</param>
/// <param name="Rounds">The numbers of the rounds in it.</param>
public sealed record ReplayLive(long SizeBytes, uint EndTick, double AgeSeconds, double BehindSeconds, double NextSeconds, bool Ended,
    double DurationSeconds, IReadOnlyList<int> Rounds);

/// <summary>
/// The replay files on disk. There is no database: at startup it reads the ends of every file (a file that was cut off is
/// finished first) and keeps the summaries in memory.
/// </summary>
public sealed class ReplayStore(IOptions<ReplaySettings> settings, ILogger<ReplayStore> logger, TimeProvider timeProvider) : IHostedService
{
    /// <summary>The longest delay <see cref="Live"/> knows the sizes for.</summary>
    public static readonly TimeSpan MaxDelay = TimeSpan.FromMinutes(10);

    /// <summary>What a viewer needs for the way of a new piece to them.</summary>
    private const double LiveSlackSeconds = 10;

    /// <summary>The file was this long, with this in it, at a time.</summary>
    private sealed record Mark(DateTimeOffset At, long Size, ReplayFoot Foot);

    /// <param name="Marks">Of the last <see cref="MaxDelay"/>, oldest first, and one before; none for a file found on disk.</param>
    private sealed record Entry(string Path, ReplaySummary Summary, uint StartTick, IReadOnlyList<Mark> Marks);

    private readonly ConcurrentDictionary<string, Entry> _replays = new();
    private readonly Lock _scanLock = new();
    private bool _scanned;

    public ReplaySettings Settings => settings.Value;

    public string Root => Path.GetFullPath(settings.Value.Directory);

    private readonly ConcurrentDictionary<ReplayRecorder, bool> _recording = new();

    /// <summary>The recorders with an open file, which are to finish it when WebAdmin stops.</summary>
    internal void SetRecording(ReplayRecorder recorder, bool recording)
    {
        if (recording)
            _recording[recorder] = true;
        else
            _recording.TryRemove(recorder, out _);
    }

    /// <summary>Reads the files in the background, so that the first list does not wait for it.</summary>
    public Task StartAsync(CancellationToken cancellationToken)
    {
        _ = Task.Run(ApplyLimits, CancellationToken.None);
        return Task.CompletedTask;
    }

    public async Task StopAsync(CancellationToken cancellationToken)
    {
        var recorders = _recording.Keys.ToList();
        foreach (var recorder in recorders)
            recorder.OnClosed();
        await Task.WhenAll(recorders.Select(r => r.LastWrite)).WaitAsync(cancellationToken).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
    }

    /// <summary>All replays, newest first, running recordings included.</summary>
    public IReadOnlyList<ReplaySummary> List()
    {
        Scan();
        return _replays.Values.Select(e => e.Summary).OrderByDescending(s => s.StartedAt).ToArray();
    }

    public ReplaySummary? Get(string id)
    {
        Scan();
        return _replays.GetValueOrDefault(id)?.Summary;
    }

    /// <summary>What there was of a replay <paramref name="delay"/> ago. Null for one that does not exist.</summary>
    public ReplayLive? Live(string id, TimeSpan delay)
    {
        Scan();
        if (!_replays.TryGetValue(id, out var entry))
            return null;

        var (now, summary, marks) = (timeProvider.GetUtcNow(), entry.Summary, entry.Marks);
        var behind = delay.TotalSeconds + ReplayRecorder.SegmentSeconds + LiveSlackSeconds;
        if (marks.Count == 0 && summary.EndedAt is { } endedAt)
        {
            // From before WebAdmin's start, which finished it: a match can go on after that
            var left = (endedAt + delay - now).TotalSeconds;
            return left > 0
                ? new ReplayLive(0, entry.StartTick, 0, behind, left, false, 0, [])
                : new ReplayLive(summary.SizeBytes, entry.StartTick + (uint)Math.Round(summary.DurationSeconds * ReplayFile.TickRate),
                    (now - endedAt).TotalSeconds, behind, 0, true, summary.DurationSeconds, summary.Rounds.Select(r => r.Number).ToArray());
        }

        var count = marks.Count(m => m.At <= now - delay);
        var ended = summary.EndedAt != null && count == marks.Count;
        var due = count < marks.Count ? marks[count].At : (marks.LastOrDefault()?.At ?? now).AddSeconds(ReplayRecorder.SegmentSeconds);
        var next = ended ? 0 : Math.Max((due + delay - now).TotalSeconds, 1);
        if (count == 0)
            return new ReplayLive(0, entry.StartTick, 0, behind, next, false, 0, []);
        var (at, size, foot) = marks[count - 1];
        return new ReplayLive(size, foot.EndTick, (now - at).TotalSeconds, behind, next, ended,
            Math.Round((foot.EndTick - (double)entry.StartTick) / ReplayFile.TickRate, 1), foot.Rounds.Select(r => r.Number).ToArray());
    }

    /// <summary>The file, readable while it is still written. Its name is safe for a download.</summary>
    public (FileStream Stream, string Name)? Open(string id)
    {
        Scan();
        if (!_replays.TryGetValue(id, out var entry))
            return null;
        try
        {
            return (new FileStream(entry.Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete), Path.GetFileName(entry.Path));
        }
        catch (IOException) when (!File.Exists(entry.Path))
        {
            _replays.TryRemove(id, out _);
            return null;
        }
    }

    /// <summary>Deletes a finished replay; false when there is none or it is still being recorded.</summary>
    public bool Delete(string id)
    {
        Scan();
        if (!_replays.TryGetValue(id, out var entry) || entry.Summary.EndedAt == null)
            return false;
        File.Delete(entry.Path);
        return _replays.TryRemove(id, out _);
    }

    /// <summary>The path for a recording's file, now in the list. The recorder calls <see cref="Update"/> as it grows. Touches no disk.</summary>
    public string Register(ReplayHead head)
    {
        var map = string.Concat(head.Map.Where(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-'));
        var path = Path.Combine(Root, head.StartedAt.ToString("yyyy-MM"), $"{head.StartedAt.UtcDateTime:yyyyMMdd-HHmmss}_{map}_{head.Id}{ReplayFile.Extension}");
        _replays[head.Id] = new Entry(path, ReplaySummary.From(head, new ReplayFoot(head.StartTick, [], []), 0, ended: false), head.StartTick, []);
        return path;
    }

    public static FileStream Create(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        return new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.Read | FileShare.Delete);
    }

    public void Update(ReplayHead head, ReplayFoot foot, long size, bool ended)
    {
        if (_replays.TryGetValue(head.Id, out var entry))
        {
            var now = timeProvider.GetUtcNow();
            // Not the head alone, which has nothing to show
            var marks = foot.EndTick > head.StartTick ? entry.Marks.Append(new Mark(now, size, foot)).ToList() : entry.Marks.ToList();
            while (marks.Count > 1 && marks[1].At <= now - MaxDelay)
                marks.RemoveAt(0);
            _replays[head.Id] = entry with { Summary = ReplaySummary.From(head, foot, size, ended), Marks = marks };
        }

        if (ended)
            ApplyLimits();
    }

    /// <summary>Writing broke off (a full disk): what is there can be played and deleted.</summary>
    public void Failed(ReplayHead head, ReplayFoot foot)
    {
        if (!_replays.TryGetValue(head.Id, out var entry))
            return;
        var file = new FileInfo(entry.Path);
        if (file is { Exists: true, Length: > 0 })
            _replays[head.Id] = entry with { Summary = ReplaySummary.From(head, foot, file.Length, ended: true), Marks = [] };
        else
            _replays.TryRemove(head.Id, out _);
    }

    private void Scan()
    {
        if (Volatile.Read(ref _scanned))
            return;

        lock (_scanLock)
        {
            if (_scanned)
                return;

            var options = new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true };
            if (Directory.Exists(Root))
                foreach (var path in Directory.EnumerateFiles(Root, "*" + ReplayFile.Extension, options))
                    try
                    {
                        // One that is being recorded right now is in the list before it is on disk
                        if (_replays.Values.Any(e => e.Path == path))
                            continue;
                        Add(path);
                    }
                    catch (Exception ex)
                    {
                        logger.LogWarning(ex, "Could not read the replay {Path}", path);
                    }

            Volatile.Write(ref _scanned, true);
        }
    }

    private void Add(string path)
    {
        (ReplayHead Head, ReplayFoot Foot)? ends;
        long size;
        using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            ends = ReplayFile.ReadEnds(file);
            size = file.Length;
        }

        if (ends == null)
        {
            // Alone: a second WebAdmin on the same folder may still be writing it
            using (var file = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            {
                ends = ReplayFile.Repair(file);
                size = file.Length;
            }

            // Stopped in its first minute: a head and nothing else
            if (ends == null && size < 4096)
                File.Delete(path);
            logger.LogInformation(ends == null ? "The replay {Path} has nothing in it" : "Finished the replay {Path}, which was cut off", path);
        }

        if (ends is var (head, foot))
            _replays.TryAdd(head.Id, new Entry(path, ReplaySummary.From(head, foot, size, ended: true), head.StartTick, []));
    }

    /// <summary>Deletes what is older or more than the settings allow, oldest first.</summary>
    public void ApplyLimits()
    {
        var ended = List().Where(s => s.EndedAt != null).ToList();
        var total = ended.Sum(s => s.SizeBytes);
        for (var i = ended.Count - 1; i >= 0; i--)
        {
            var tooOld = Settings.MaxAgeDays > 0 && ended[i].EndedAt < timeProvider.GetUtcNow().AddDays(-Settings.MaxAgeDays);
            var tooMuch = Settings.MaxTotalMegabytes > 0 && total > (long)Settings.MaxTotalMegabytes << 20;
            if (!tooOld && !tooMuch)
                break;
            try
            {
                if (Delete(ended[i].Id))
                    logger.LogInformation("Deleted the replay {Id} of {StartedAt} ({Reason})", ended[i].Id, ended[i].StartedAt,
                        tooOld ? "older than Replays:MaxAgeDays" : "over Replays:MaxTotalMegabytes");
                total -= ended[i].SizeBytes;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                logger.LogWarning(ex, "Could not delete the replay {Id}", ended[i].Id);
            }
        }
    }
}
