using System.Threading.Channels;
using BF2WebAdmin.Common.Entities.Game;
using BF2WebAdmin.Server.AdminChannel;
using BF2WebAdmin.Server.Entities;
using BF2WebAdmin.Server.Modules.Heli2v2;

namespace BF2WebAdmin.Server.Replays;

public enum RecordingState
{
    Idle,
    /// <summary>A crew is ready: the streams run at 30 Hz and the last seconds are kept, so a match's start is not cut.</summary>
    Armed,
    Recording,
}

/// <summary>GET /api/servers/{serverId}/recording.</summary>
public sealed record RecordingDto(string State, string? ReplayId, DateTimeOffset? StartedAt, string? Trigger, bool AutoRecord);

/// <summary>An object of the map builder that stands on the map, by its item's id. Rotation is yaw, pitch and roll.</summary>
public sealed record ReplayObject(int Id, string Template, Vec3 Position, Vec3 Rotation);

/// <summary>
/// Records one game server into .bf2r files (docs/replays.md). While it is armed or records it has the admin channel's
/// streams at 30 Hz, with the rockets, the shots and the damage. The stream and event methods run on the admin channel's
/// apply loop, the rest on the modules' and the web API's threads, so all of it is under one lock; encoding and writing
/// happen on their own task and never hold up the admin channel.
/// </summary>
public sealed class ReplayRecorder
{
    /// <summary>The projectiles whose flights are recorded. The rockets have no networkable: ids from 0x10000.</summary>
    public static readonly string[] Projectiles =
    [
        "agm114_hellfire_tv", "agm114_hellfire", "hydra_70", "ahe_ah1z_HydraLauncher_Projectile", "ahe_z10_S8Launcher_Projectile",
        "ahe_havoc_S8Launcher_Projectile",
    ];

    /// <summary>A recording's piece: it is written when it is over.</summary>
    public const int SegmentSeconds = 60;

    private const uint SegmentTicks = SegmentSeconds * ReplayFile.TickRate;
    private const uint ArmedSegmentTicks = 5 * ReplayFile.TickRate;
    private const int ArmedSegments = 4;
    private const uint TailTicks = 6 * ReplayFile.TickRate;

    /// <summary>A ready line keeps the recorder armed this long: as long as a pending round waits for the others.</summary>
    private const uint ArmedForTicks = 5 * 60 * ReplayFile.TickRate;

    /// <summary>A match's recording ends this long after its last round. The next round starts a new one.</summary>
    private const uint IdleTicks = 10 * 60 * ReplayFile.TickRate;

    /// <summary>A round that is open this long was dropped (a player left or said "pad"): nobody tells the recorder.</summary>
    private const uint DroppedRoundTicks = 30 * 60 * ReplayFile.TickRate;

    /// <param name="Built">What was built when it began.</param>
    private sealed record Part(ReplayBuffer Buffer, uint LastTick, List<object> Events, IReadOnlyList<ReplayObject> Built);

    private sealed class Recording(ReplayHead head, Channel<(byte[]? Bytes, Part? Part, ReplayFoot Foot, bool Last)> queue)
    {
        public ReplayHead Head { get; } = head;
        public Channel<(byte[]? Bytes, Part? Part, ReplayFoot Foot, bool Last)> Queue { get; } = queue;
        public Dictionary<int, ReplayPlayer> Players { get; } = new();
        public List<ReplayPlayer> Left { get; } = [];
        public List<ReplayRound> Rounds { get; } = [];
        public uint? StopTick { get; set; }
        public uint LastRoundTick { get; set; } = head.StartTick;

        /// <summary>When somebody started it, on this map or an earlier one.</summary>
        public uint Since { get; init; } = head.StartTick;
    }

    private readonly GameServer _server;
    private readonly ReplayStore? _store;
    private readonly ILogger _logger;
    private readonly TimeProvider _time;
    private readonly Lock _lock = new();
    private readonly Queue<Part> _armedParts = new();
    private ReplayBuffer? _buffer;
    private List<object> _events = [];
    private Recording? _recording;
    private uint _tick;
    private uint _armedUntil;
    private bool _wantArmed;
    private (string Trigger, Guid? MatchId, uint? Since)? _startRequest;
    private string? _map;
    private readonly Dictionary<int, byte> _seats = new();
    private Guid? _matchId;

    /// <summary>What the map builder has on which map: a new map's recording must not begin with the old one's.</summary>
    private (string? Map, IReadOnlyList<ReplayObject> Objects) _built = (null, []);

    /// <summary>What was built when <see cref="_buffer"/> began.</summary>
    private IReadOnlyList<ReplayObject> _builtBefore = [];

    /// <summary>The match whose recording somebody stopped by hand: its next rounds do not start one again.</summary>
    private Guid? _declinedMatchId;

    public ReplayRecorder(GameServer server, ReplayStore? store, ILogger logger, TimeProvider time)
    {
        _server = server;
        _store = store;
        _logger = logger;
        _time = time;
    }

    /// <summary>The streams' rates have to change: raised outside the lock.</summary>
    public event Action? ActiveChanged;

    /// <summary>Raised when the state changes, for the web UI.</summary>
    public event Action? StateChanged;

    public Task LastWrite { get; private set; } = Task.CompletedTask;

    public bool AutoRecord => _store?.Settings.AutoRecord ?? false;

    /// <summary>Whether it needs the streams at 30 Hz.</summary>
    public bool IsActive
    {
        get
        {
            lock (_lock)
                return _recording != null || _wantArmed || _startRequest != null;
        }
    }

    public RecordingDto Status
    {
        get
        {
            lock (_lock)
            {
                var state = _recording != null || _startRequest != null ? RecordingState.Recording : _wantArmed ? RecordingState.Armed : RecordingState.Idle;
                return new RecordingDto(state.ToString().ToLowerInvariant(), _recording?.Head.Id, _recording?.Head.StartedAt,
                    _recording?.Head.Trigger ?? _startRequest?.Trigger, AutoRecord);
            }
        }
    }

    // ---------------------------------------------------------------- control

    /// <summary>A crew said ready: start collecting, in case it becomes a round.</summary>
    public void Arm() => Change(() =>
    {
        if (_store == null || _recording != null)
            return;
        _armedUntil = _tick + ArmedForTicks;
        _wantArmed = true;
    });

    /// <summary>Starts a recording at the next frame (with the seconds before it when armed). False when one is running.</summary>
    public bool Start(string trigger, Guid? matchId = null)
    {
        var started = false;
        Change(() =>
        {
            if (_store == null)
                return;
            if (_recording is { } running)
            {
                if (trigger != "match")
                    return;

                // A match goes on in the recording that runs; another match gets its own
                if (running.Head.Trigger == "manual" || running.Head.MatchId == matchId)
                {
                    running.StopTick = null;
                    return;
                }

                Finish();
            }

            if (trigger == "manual")
                _declinedMatchId = null;
            _startRequest ??= (trigger, matchId, null);
            started = true;
        });
        return started;
    }

    /// <summary>Ends the recording, a few seconds from now when <paramref name="tail"/>. False when nothing records.</summary>
    public bool Stop(bool tail = false)
    {
        var stopped = false;
        Change(() =>
        {
            stopped = _recording != null || _startRequest != null;
            if (stopped && !tail)
                _declinedMatchId = _matchId;
            _startRequest = null;
            if (_recording is { } recording && tail)
                recording.StopTick = _tick + TailTicks;
            else
                Finish();
        });
        return stopped;
    }

    public bool Mark(string label)
    {
        lock (_lock)
        {
            if (_recording == null)
                return false;
            _events.Add(new { t = _tick, k = "mark", label });
            return true;
        }
    }

    private void Change(Action action)
    {
        var before = Status;
        var active = IsActive;
        lock (_lock)
            action();
        if (active != IsActive)
            ActiveChanged?.Invoke();
        if (before != Status)
            StateChanged?.Invoke();
    }

    // ---------------------------------------------------------------- the match, from the modules

    public void OnRoundStart(Round round)
    {
        bool declined;
        lock (_lock)
        {
            _pendingRound = round;
            _matchId = round.MatchId;
            declined = round.MatchId is { } id && id == _declinedMatchId;
        }

        if (AutoRecord && !declined)
            Start("match", round.MatchId);
        lock (_lock)
            AddPendingRound();
    }

    /// <summary>The round being played, until it is in a recording: one that starts during it has it too.</summary>
    private Round? _pendingRound;

    private void AddPendingRound()
    {
        if (_recording is not { } recording || _pendingRound is not { } round)
            return;
        _pendingRound = null;
        var number = recording.Rounds.Count + 1;
        if (round.RoundStart is { } start && _server.ModManager?.GetModule<Heli2v2Module>()?.FindRound(start) is { } live && live.RoundId == round.Id)
            number = live.Number;
        var replayRound = new ReplayRound(round.Id, number, _tick, null, 0, round.Players.Select(p => new ReplayRoundPlayer(p.Player.Index, p.PlayerName,
            ReplayFile.PlayerId(p.PlayerHash), p.TeamId, _seats.TryGetValue(p.Player.Index, out var seat) && seat != 255 ? seat : -1,
            p.Player.Vehicle?.RootVehicleTemplate ?? "")).ToArray());
        recording.Rounds.Add(replayRound);
        recording.LastRoundTick = _tick;
        _events.Add(new { t = _tick, k = "roundStart", round = replayRound });
    }

    public void OnRoundEnd(Round round)
    {
        lock (_lock)
        {
            if (_pendingRound?.Id == round.Id)
                _pendingRound = null;
            if (_recording is not { } recording)
                return;
            var index = recording.Rounds.FindIndex(r => r.Id == round.Id);
            if (index < 0)
                return;
            var ended = recording.Rounds[index] with { EndTick = _tick, Winner = round.WinningTeamId };
            recording.Rounds[index] = ended;
            recording.LastRoundTick = _tick;
            _events.Add(new { t = _tick, k = "roundEnd", round = ended });
        }
    }

    /// <summary>The match is over. A recording somebody started by hand goes on.</summary>
    public void OnMatchEnd()
    {
        bool own;
        lock (_lock)
            own = (_recording?.Head.Trigger ?? _startRequest?.Trigger) == "match";
        if (own)
            Stop(tail: true);
    }

    // ---------------------------------------------------------------- streams, on the apply loop

    public void OnFrame(AdminMessage message)
    {
        var tick = message switch
        {
            PlayerStream s => s.Tick,
            VehicleStream s => s.Tick,
            ProjectileStream s => s.Tick,
            AimStream s => s.Tick,
            _ => 0u,
        };
        if (tick == 0)
            return;

        var changed = false;
        lock (_lock)
        {
            // The server's clock started over: a new link or a new game server
            if (tick + 10 * ReplayFile.TickRate < _tick)
            {
                changed = _recording != null || _wantArmed;
                Finish();
                _buffer = null;
                _tick = 0;
            }

            if (tick > _tick)
            {
                changed |= OnTickComplete(tick);
                _tick = tick;
            }

            if (_buffer != null && tick >= _buffer.FirstTick)
                switch (message)
                {
                    case PlayerStream s:
                        _buffer.Add(s);
                        foreach (var (id, p) in s.Players)
                            _seats[id] = p.Seat;
                        break;
                    case VehicleStream s: _buffer.Add(s); break;
                    case ProjectileStream s: _buffer.Add(s); break;
                    case AimStream s: _buffer.Add(s); break;
                }
        }

        if (changed)
        {
            ActiveChanged?.Invoke();
            StateChanged?.Invoke();
        }
    }

    /// <summary>All frames up to _tick are in; <paramref name="next"/> begins. Returns whether the state changed.</summary>
    private bool OnTickComplete(uint next)
    {
        _buffer?.CloseTick();
        var changed = OnMap(_server.Map?.Name);

        if (_wantArmed && _startRequest == null && _tick > _armedUntil)
        {
            _wantArmed = false;
            changed = true;
        }

        if (_recording == null && !_wantArmed && _startRequest == null)
        {
            _buffer = null;
            _armedParts.Clear();
            _events = [];
            return changed;
        }

        if (_buffer == null)
        {
            _buffer = new ReplayBuffer(next);
            _builtBefore = Built;
        }

        if (_startRequest is { } request)
        {
            _startRequest = null;
            _wantArmed = false;
            Begin(request.Trigger, request.MatchId, request.Since, next);
            return true;
        }

        var length = _recording == null ? ArmedSegmentTicks : SegmentTicks;
        if (next - _buffer.FirstTick >= length)
            Cut(next);

        if (_recording is { } recording)
        {
            var match = recording.Head.Trigger == "match";
            if (recording.StopTick is { } stop && next >= stop ||
                match && next - recording.LastRoundTick > (recording.Rounds.LastOrDefault() is { EndTick: null } ? DroppedRoundTicks : IdleTicks) ||
                !match && next - recording.Since > (uint)_store!.Settings.MaxManualMinutes * 60 * ReplayFile.TickRate)
            {
                Finish();
                changed = true;
            }
        }

        return changed;
    }

    /// <summary>A replay is of one map: another one ends it. What somebody started by hand goes on in a new file.</summary>
    private bool OnMap(string? map)
    {
        if (map == _map || string.IsNullOrEmpty(map))
            return false;
        var known = _map != null;
        _map = map;
        if (!known || _recording == null && !_wantArmed)
            return false;

        if (_recording is { Head.Trigger: "manual" } recording)
        {
            Finish();
            _startRequest ??= ("manual", null, recording.Since);
        }
        else
        {
            Finish();
        }

        return true;
    }

    private void Cut(uint next)
    {
        var part = new Part(_buffer!, _tick, _events, _builtBefore);
        _buffer = new ReplayBuffer(next, _buffer);
        _builtBefore = Built;
        _events = [];
        if (_recording != null)
        {
            Write(part);
            return;
        }

        _armedParts.Enqueue(part);
        while (_armedParts.Count > ArmedSegments)
            _armedParts.Dequeue();
    }

    private void Begin(string trigger, Guid? matchId, uint? since, uint next)
    {
        var first = _armedParts.Count > 0 ? _armedParts.Peek().Buffer.FirstTick : _buffer!.FirstTick;
        var teams = _server.Teams.ToList();
        var head = new ReplayHead(Guid.NewGuid().ToString("N")[..12], _server.Id, _server.Name, _server.Map?.Name ?? "", _server.Map?.GameMode ?? "",
            _time.GetUtcNow().AddSeconds(-(next - (double)first) / ReplayFile.TickRate), first, trigger, matchId,
            teams.FirstOrDefault(t => t.Id == 1)?.Name ?? "", teams.FirstOrDefault(t => t.Id == 2)?.Name ?? "",
            new ReplayScale(ReplaySegment.PositionScale, ReplaySegment.RotationScale, ReplaySegment.HealthScale, ReplaySegment.VelocityScale,
                ReplaySegment.DistanceScale));
        var queue = Channel.CreateUnbounded<(byte[]? Bytes, Part? Part, ReplayFoot Foot, bool Last)>(new UnboundedChannelOptions { SingleReader = true });
        var recording = new Recording(head, queue) { Since = since ?? first };
        var path = _store!.Register(head);
        LastWrite = Task.Run(() => WriteAsync(recording, path));
        _recording = recording;
        _store.SetRecording(this, true);
        recording.LastRoundTick = next;
        _logger.LogInformation("Recording {ServerId}: replay {ReplayId} started ({Trigger})", _server.Id, head.Id, trigger);

        var opening = new List<object>();
        foreach (var player in _server.Players)
            opening.Add(Join(recording, player, first));
        var built = _armedParts.Count > 0 ? _armedParts.Peek().Built : _builtBefore;
        if (built.Count > 0)
            opening.Add(Build(first, built, []));
        // After the players: the list then names them from the start
        queue.Writer.TryWrite(([.. ReplayFile.Header, .. ReplayFile.JsonChunk(ReplayFile.Head, head)], null, Foot(recording, first), false));
        if (_armedParts.Count > 0)
            _armedParts.Peek().Events.InsertRange(0, opening);
        else
            _events.InsertRange(0, opening);
        while (_armedParts.TryDequeue(out var part))
            Write(part);

        // The very first frame of a link has no tick before it
        _tick = Math.Max(_tick, first);
        AddPendingRound();
    }

    private static object Join(Recording recording, Player player, uint tick)
    {
        if (recording.Players.Remove(player.Index, out var before))
            recording.Left.Add(before with { To = tick });
        var joined = new ReplayPlayer(player.Index, player.Name, ReplayFile.PlayerId(player.Hash), player.Country?.Code, player.IsBot, tick, tick);
        recording.Players[player.Index] = joined;
        return new { t = tick, k = "join", player = joined };
    }

    private static ReplayFoot Foot(Recording recording, uint lastTick) => new(lastTick,
        [.. recording.Left, .. recording.Players.Values.Select(p => p with { To = lastTick })], recording.Rounds.ToArray());

    private void Write(Part part, bool last = false) => _recording!.Queue.Writer.TryWrite((null, part, Foot(_recording, part.LastTick), last));

    /// <summary>Closes the file with what there is. The caller raises the events.</summary>
    private void Finish()
    {
        _wantArmed = false;
        _armedParts.Clear();
        if (_recording is not { } recording)
        {
            _buffer = null;
            _events = [];
            return;
        }

        if (_buffer != null)
        {
            _buffer.CloseTick();
            Write(new Part(_buffer, Math.Max(_tick, _buffer.FirstTick), _events, _builtBefore), last: true);
        }

        recording.Queue.Writer.Complete();
        _recording = null;
        _buffer = null;
        _events = [];
        _logger.LogInformation("Recording {ServerId}: replay {ReplayId} stopped", _server.Id, recording.Head.Id);
    }

    private async Task WriteAsync(Recording recording, string path)
    {
        var foot = new ReplayFoot(recording.Head.StartTick, [], []);
        try
        {
            // Here, not where the recording starts: a slow disk must not hold up the admin channel
            await using (var file = ReplayStore.Create(path))
            {
                await foreach (var (bytes, part, latest, _) in recording.Queue.Reader.ReadAllAsync())
                {
                    foot = latest;
                    if (bytes != null)
                    {
                        await file.WriteAsync(bytes);
                    }
                    else if (part != null)
                    {
                        await file.WriteAsync(ReplayFile.Chunk(ReplayFile.Segment, part.Buffer.Build(part.LastTick).Encode()));
                        await file.WriteAsync(ReplayFile.JsonChunk(ReplayFile.Events, part.Events));
                    }

                    await file.FlushAsync();
                    _store!.Update(recording.Head, foot, file.Length, ended: false);
                }

                await file.WriteAsync(ReplayFile.FootChunk(foot, file.Length));
                await file.FlushAsync();
                _store!.Update(recording.Head, foot, file.Length, ended: true);
            }

            var size = _store.Get(recording.Head.Id)?.SizeBytes ?? 0;
            _logger.LogInformation("Recording {ServerId}: replay {ReplayId} is {Seconds:0} s, {Rounds} rounds, {Size} bytes", _server.Id, recording.Head.Id,
                (foot.EndTick - recording.Head.StartTick) / (double)ReplayFile.TickRate, foot.Rounds.Count, size);
            StateChanged?.Invoke();
        }
        catch (Exception ex)
        {
            // The file stays as far as it came; the store finishes it at the next start
            _logger.LogError(ex, "Recording {ServerId}: writing replay {ReplayId} to {Path} failed", _server.Id, recording.Head.Id, path);
            _store!.Failed(recording.Head, foot);
            Change(() =>
            {
                if (_recording != recording)
                    return;
                _recording = null;
                _buffer = null;
                _events = [];
            });
        }
        finally
        {
            lock (_lock)
                if (_recording == null)
                    _store!.SetRecording(this, false);
        }
    }

    /// <summary>The link closed or the server is dropped.</summary>
    public void OnClosed() => Change(Finish);

    /// <summary>After lost events or on a new link the players may be others than the ones the connect events told about.</summary>
    public void OnSnapshot()
    {
        lock (_lock)
        {
            if (_recording is not { } recording)
                return;
            var players = _server.Players.ToList();
            foreach (var gone in recording.Players.Values.Where(p => players.All(q => q.Index != p.Id)).ToList())
                Leave(recording, gone.Id, _tick);
            foreach (var player in players)
                if (!recording.Players.TryGetValue(player.Index, out var known) || known.Name != player.Name || known.Hash != ReplayFile.PlayerId(player.Hash))
                {
                    Leave(recording, player.Index, _tick);
                    _events.Add(Join(recording, player, _tick));
                }
        }
    }

    private void Leave(Recording recording, int id, uint tick)
    {
        if (!recording.Players.Remove(id, out var left))
            return;
        left = left with { To = tick };
        recording.Left.Add(left);
        _events.Add(new { t = tick, k = "leave", player = left });
    }

    // ---------------------------------------------------------------- events, on the apply loop

    public void OnEvent(AdminEvent e)
    {
        lock (_lock)
        {
            if (_buffer == null)
                return;

            switch (e)
            {
                case EvWeaponFire ev:
                    _buffer.Add(ev);
                    break;
                case EvTvAim ev:
                    _buffer.Add(ev);
                    break;
                case EvProjectileCollision ev:
                    if (!_collisions.TryGetValue(ev.Id, out var list) || list.Count > 0 && ev.Tick > list[^1].Tick + 300)
                        _collisions[ev.Id] = list = [];
                    if (list.Count < 16)
                        list.Add(ev);
                    break;
                case EvProjectileTrace ev:
                    AddTrace(ev);
                    break;
                case EvPlayerConnect ev:
                    if (_recording != null && _server.FindPlayer(ev.Player.Id) is { } player)
                        _events.Add(Join(_recording, player, ev.Tick));
                    break;
                case EvPlayerDisconnect ev:
                    if (_recording != null)
                        Leave(_recording, ev.Player, ev.Tick);
                    break;
                default:
                    if (ToEvent(e) is { } replayEvent)
                        _events.Add(replayEvent);
                    break;
            }
        }
    }

    // ---------------------------------------------------------------- the map builder, on its thread

    /// <summary>The map builder's objects changed. A recording has them from its start on, then what changes.</summary>
    public void OnBuilt(string? map, IReadOnlyList<ReplayObject> objects)
    {
        lock (_lock)
        {
            var before = _built.Objects.ToHashSet();
            var added = objects.Where(o => !before.Contains(o)).ToList();
            var removed = before.Except(objects).Select(o => o.Id).ToList();
            _built = (map, objects);
            if (_buffer != null && (added.Count > 0 || removed.Count > 0))
                _events.Add(Build(_tick, added, removed));
        }
    }

    private IReadOnlyList<ReplayObject> Built =>
        _built.Map == null || _map == null || _built.Map.Equals(_map, StringComparison.OrdinalIgnoreCase) ? _built.Objects : [];

    /// <summary>One that was moved is removed and added, with the same id.</summary>
    private static object Build(uint tick, IReadOnlyList<ReplayObject> added, IReadOnlyList<int> removed) => new
    {
        t = tick, k = "build", removed,
        added = added.Select(o => new { id = o.Id, template = o.Template, p = Pos(o.Position, 3), r = Pos(o.Rotation) }).ToArray(),
    };

    private readonly Dictionary<uint, List<EvProjectileCollision>> _collisions = new();

    /// <summary>The trace's numbers go into the segment, the rest into an event, in the same order (docs/replays.md).</summary>
    private void AddTrace(EvProjectileTrace e)
    {
        var collisions = _collisions.Remove(e.Id, out var found)
            ? found.Where(c => c.Tick + 1 >= e.FirstTick && c.Tick <= e.FirstTick + e.Samples.Count + 1).ToList()
            : [];
        var outcome = collisions.FirstOrDefault() is { } first
            ? first.Kind == EvProjectileCollision.KindTerrain ? "terrain" : "hit"
            : (e.Flags & EvProjectileTrace.FlagCut) != 0 ? "cut" : "miss";
        _buffer!.Add(e);
        _events.Add(new
        {
            t = e.Tick,
            k = "trace",
            outcome,
            collisions = collisions.Select(c => new
            {
                tick = c.Tick,
                kind = c.Kind == EvProjectileCollision.KindTerrain ? "terrain" : "object",
                root = c.RootNetId,
                rootTemplate = c.RootTemplate,
                part = c.PartTemplate,
                player = c.PartPlayer,
                rewound = (c.Flags & EvProjectileCollision.FlagRewound) != 0,
                p = Pos(c.Position),
                n = Pos(c.Normal, 3),
            }),
        });
    }

    /// <summary>
    /// What a player says with the radio menu, by the message's place among the voice messages of the mod bf2
    /// (openbf2-server-ext docs/admin-channel.md, "Radio"). Null for the others: announcements, orders and what the game says
    /// for a player.
    /// </summary>
    internal static string? RadioMessage(int id) => id switch
    {
        112 => "roger",
        113 => "negative",
        114 => "thanks",
        115 => "sorry",
        >= 116 and <= 126 => "spotted",
        129 => "pickup",
        130 => "getIn",
        135 => "medic",
        136 => "backup",
        138 => "ammo",
        139 => "repair",
        140 => "bailOut",
        141 => "go",
        143 => "follow",
        _ => null,
    };

    private object? ToEvent(AdminEvent e) => e switch
    {
        EvKill ev => new
        {
            t = ev.Tick, k = "kill", victim = ev.Victim, attacker = ev.Attacker, weapon = ev.Weapon, kind = (int)ev.Kind, vp = Pos(ev.VictimPosition),
            ap = Pos(ev.AttackerPosition), vehicle = ev.VictimTemplate,
        },
        EvSpotted ev => new { t = ev.Tick, k = "spot", player = (int)ev.Player, root = ev.TargetNetId, x = R(ev.X), z = R(ev.Z) },
        EvRadio ev when RadioMessage(ev.Message) is { } say => new { t = ev.Tick, k = "radio", player = (int)ev.Player, say },
        EvDeath ev => new { t = ev.Tick, k = "death", player = ev.Player, p = Pos(ev.Position) },
        EvSpawn ev => new { t = ev.Tick, k = "spawn", player = ev.Player, p = Pos(ev.Position) },
        EvChat ev => new
        {
            t = ev.Tick, k = "chat", player = ev.Sender, name = ev.Sender >= 0 ? _server.FindPlayer(ev.Sender)?.Name ?? "" : "",
            channel = ev.ChannelName, text = AdminStateApplier.StripChatPrefixes(ev.Text),
        },
        // A wreck burns on: only what hurt it
        EvDamage { Before: > 0 } ev => new
        {
            t = ev.Tick, k = "damage", victim = ev.VictimPlayer, root = ev.VictimNetId, attacker = ev.Attacker, weapon = ev.Weapon,
            projectile = ev.Projectile, amount = R(ev.Amount), hp = R(ev.After), max = R(ev.Max),
        },
        EvProjectileHit ev => new
        {
            t = ev.Tick, k = "impact", id = ev.Id, template = ev.Template, owner = ev.Owner, hit = (ev.Flags & 2) != 0, root = ev.VictimNetId,
            p = Pos(ev.Position),
        },
        EvVehicleDestroyed ev => new { t = ev.Tick, k = "destroyed", root = ev.NetId, template = ev.Template, attacker = ev.Attacker, p = Pos(ev.Position) },
        EvScoreChange ev => new { t = ev.Tick, k = "score", player = ev.Player, score = ev.Score.Score, kills = ev.Score.Kills, deaths = ev.Score.Deaths },
        _ => null,
    };

    /// <summary>JSON has no NaN or infinity: one from the game must not end the recording.</summary>
    private static double R(float v, int digits = 2) => float.IsFinite(v) ? Math.Round(v, digits) : 0;

    private static double[] Pos(Vec3 v, int digits = 2) => [R(v.X, digits), R(v.Y, digits), R(v.Z, digits)];
}
