using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace BF2WebAdmin.Server.Replays;

// The JSON parts of a replay file, with the names and shapes of the web UI's src/replay/types.ts

/// <summary>How many of a segment's units make a metre, a degree, full health and 1 m/s.</summary>
public sealed record ReplayScale(float Position, float Rotation, float Health, float Velocity, float Distance);

public sealed record ReplayHead(string Id, string ServerId, string ServerName, string Map, string Mode, DateTimeOffset StartedAt, uint StartTick,
    string Trigger, Guid? MatchId, string Team1, string Team2, ReplayScale Scale);

/// <summary>Hash is a hash of the player's key (<see cref="ReplayFile.PlayerId"/>), never the CD-key hash: files get shared.</summary>
public sealed record ReplayPlayer(int Id, string Name, string Hash, string? Country, bool Bot, uint From, uint To);

public sealed record ReplayRoundPlayer(int Id, string Name, string Hash, int Team, int Seat, string Vehicle);

public sealed record ReplayRound(Guid Id, int Number, uint StartTick, uint? EndTick, int Winner, IReadOnlyList<ReplayRoundPlayer> Players);

public sealed record ReplayFoot(uint EndTick, IReadOnlyList<ReplayPlayer> Players, IReadOnlyList<ReplayRound> Rounds);

/// <summary>A replay in the list (GET /api/replays). EndedAt is null while it records.</summary>
public sealed record ReplaySummary(string Id, string ServerId, string ServerName, string Map, string Mode, DateTimeOffset StartedAt,
    DateTimeOffset? EndedAt, double DurationSeconds, long SizeBytes, string Trigger, Guid? MatchId, IReadOnlyList<ReplayPlayer> Players,
    IReadOnlyList<ReplayRound> Rounds)
{
    public static ReplaySummary From(ReplayHead head, ReplayFoot foot, long size, bool ended)
    {
        var seconds = Math.Round((foot.EndTick - (double)head.StartTick) / ReplayFile.TickRate, 1);
        return new ReplaySummary(head.Id, head.ServerId, head.ServerName, head.Map, head.Mode, head.StartedAt,
            ended ? head.StartedAt.AddSeconds(seconds) : null, seconds, size, head.Trigger, head.MatchId, foot.Players, foot.Rounds);
    }
}

/// <summary>
/// The container of a .bf2r file (docs/replays.md): a header and chunks, each with its length and CRC-32. Files are only
/// appended to, a whole chunk at a time.
/// </summary>
public static class ReplayFile
{
    public const string Extension = ".bf2r";
    public const byte Version = 1;
    public const int TickRate = 30;
    public const string Head = "HEAD", Segment = "SEGM", Events = "EVNT", Foot = "FOOT";
    private const int MaxChunk = 64 << 20;

    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>The same player has the same id in every file; the CD-key hash cannot be read back from it.</summary>
    public static string PlayerId(string? playerKey) => string.IsNullOrEmpty(playerKey)
        ? ""
        : Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes("bf2r:" + playerKey)).AsSpan(0, 8));

    public static byte[] Header => [(byte)'B', (byte)'F', (byte)'2', (byte)'R', Version, 0, 0, 0];

    private static readonly uint[] CrcTable = Enumerable.Range(0, 256).Select(n =>
    {
        var c = (uint)n;
        for (var i = 0; i < 8; i++)
            c = (c & 1) != 0 ? 0xEDB88320 ^ c >> 1 : c >> 1;
        return c;
    }).ToArray();

    /// <summary>The CRC-32 of zip and PNG.</summary>
    public static uint Crc32(ReadOnlySpan<byte> data)
    {
        var c = uint.MaxValue;
        foreach (var b in data)
            c = CrcTable[(byte)(c ^ b)] ^ c >> 8;
        return ~c;
    }

    public static byte[] Chunk(string type, ReadOnlySpan<byte> payload)
    {
        var chunk = new byte[12 + payload.Length];
        Encoding.ASCII.GetBytes(type, chunk);
        BitConverter.TryWriteBytes(chunk.AsSpan(4), payload.Length);
        BitConverter.TryWriteBytes(chunk.AsSpan(8), Crc32(payload));
        payload.CopyTo(chunk.AsSpan(12));
        return chunk;
    }

    public static byte[] JsonChunk(string type, object value)
    {
        using var buffer = new MemoryStream();
        using (var deflate = new DeflateStream(buffer, CompressionLevel.SmallestSize, leaveOpen: true))
            JsonSerializer.Serialize(deflate, value, value.GetType(), Json);
        return Chunk(type, buffer.GetBuffer().AsSpan(0, (int)buffer.Length));
    }

    /// <summary>The last chunk and the file's end: where that chunk starts, so a reader finds it without the rest.</summary>
    public static byte[] FootChunk(ReplayFoot foot, long offset) =>
        [.. JsonChunk(Foot, foot), .. BitConverter.GetBytes((uint)offset), (byte)'B', (byte)'F', (byte)'2', (byte)'E'];

    public static T ReadJson<T>(ReadOnlySpan<byte> payload)
    {
        using var deflate = new DeflateStream(new MemoryStream(payload.ToArray()), CompressionMode.Decompress);
        return JsonSerializer.Deserialize<T>(deflate, Json) ?? throw new InvalidDataException("Empty JSON in a replay file");
    }

    /// <summary>The whole chunks of a file, in order; stops at the first one that is cut off or damaged.</summary>
    public static IEnumerable<(string Type, long Offset, byte[] Payload)> ReadChunks(Stream file)
    {
        var header = new byte[12];
        if (file.ReadAtLeast(header.AsSpan(0, 8), 8, false) < 8 || !header.AsSpan(0, 4).SequenceEqual("BF2R"u8))
            throw new InvalidDataException("Not a replay file");
        if (header[4] != Version)
            throw new InvalidDataException($"Replay file version {header[4]}, not {Version}");

        while (true)
        {
            var offset = file.Position;
            if (file.ReadAtLeast(header, 12, false) < 12)
                yield break;
            var length = BitConverter.ToInt32(header, 4);
            if (length is < 0 or > MaxChunk || length > file.Length - file.Position)
                yield break;
            var payload = new byte[length];
            file.ReadExactly(payload);
            if (Crc32(payload) != BitConverter.ToUInt32(header, 8))
                yield break;
            yield return (Encoding.ASCII.GetString(header, 0, 4), offset, payload);
        }
    }

    /// <summary>The head and foot of a finished file, without reading the rest; null when it has no foot (cut off).</summary>
    public static (ReplayHead Head, ReplayFoot Foot)? ReadEnds(Stream file)
    {
        file.Position = 0;
        var head = ReadHead(file);
        if (file.Length < 28)
            return null;

        var end = new byte[8];
        file.Position = file.Length - 8;
        file.ReadExactly(end);
        var offset = BitConverter.ToUInt32(end);
        if (!end.AsSpan(4).SequenceEqual("BF2E"u8) || offset > file.Length - 20)
            return null;

        file.Position = offset;
        var header = new byte[12];
        file.ReadExactly(header);
        var length = BitConverter.ToInt32(header, 4);
        if (!header.AsSpan(0, 4).SequenceEqual("FOOT"u8) || length != file.Length - 8 - offset - 12)
            return null;
        var payload = new byte[length];
        file.ReadExactly(payload);
        return (head, ReadJson<ReplayFoot>(payload));
    }

    private static ReplayHead ReadHead(Stream file)
    {
        var (type, _, payload) = ReadChunks(file).FirstOrDefault();
        return type == Head ? ReadJson<ReplayHead>(payload) : throw new InvalidDataException("The replay file has no head");
    }

    /// <summary>
    /// Finishes a file that was cut off (WebAdmin was stopped while it recorded): drops a half-written chunk and appends
    /// the foot, made of the events. Returns null and leaves the file when it has no segment.
    /// </summary>
    public static (ReplayHead Head, ReplayFoot Foot)? Repair(FileStream file)
    {
        file.Position = 0;
        ReplayHead? head = null;
        long end = 0;
        uint lastTick = 0;
        var players = new Dictionary<int, ReplayPlayer>();
        var left = new List<ReplayPlayer>();
        var rounds = new Dictionary<Guid, ReplayRound>();
        foreach (var (type, offset, payload) in ReadChunks(file))
        {
            if (type == Foot)
                break;
            end = offset + 12 + payload.Length;
            if (type == Head)
                head = ReadJson<ReplayHead>(payload);
            else if (type == Segment)
                lastTick = BitConverter.ToUInt32(payload, 4);
            else if (type == Events)
                foreach (var e in ReadJson<JsonArray>(payload))
                    switch ((string?)e!["k"])
                    {
                        case "join":
                            var joined = e["player"].Deserialize<ReplayPlayer>(Json)!;
                            players[joined.Id] = joined;
                            break;
                        case "leave":
                            var gone = e["player"].Deserialize<ReplayPlayer>(Json)!;
                            players.Remove(gone.Id);
                            left.Add(gone);
                            break;
                        case "roundStart" or "roundEnd":
                            var round = e["round"].Deserialize<ReplayRound>(Json)!;
                            rounds[round.Id] = round;
                            break;
                    }
        }

        if (head == null || lastTick == 0)
            return null;

        var foot = new ReplayFoot(lastTick, [.. left, .. players.Values.Select(p => p with { To = lastTick })],
            rounds.Values.OrderBy(r => r.StartTick).ToArray());
        file.SetLength(end);
        file.Position = end;
        file.Write(FootChunk(foot, end));
        file.Flush();
        return (head, foot);
    }
}
