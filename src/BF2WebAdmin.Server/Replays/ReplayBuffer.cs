using BF2WebAdmin.Server.AdminChannel;

namespace BF2WebAdmin.Server.Replays;

/// <summary>
/// The admin channel's stream frames of a while, as a segment's integers. A camera, a weapon and a shot are kept in the
/// frame of the vehicle they belong to, which needs that vehicle's pose of the same tick: they wait until the tick is
/// complete (<see cref="CloseTick"/>), whatever order its frames came in.
/// </summary>
public sealed class ReplayBuffer
{
    private const int FullTurn = 360 * (int)ReplaySegment.RotationScale;
    private const int PoseTicks = 16;
    private const double MaxDistance = 100_000;

    private sealed class Track(int[] key, int columns)
    {
        public readonly int[] Key = key;
        public readonly List<int> Ticks = [];
        public readonly List<int>[] Columns = Enumerable.Range(0, columns).Select(_ => new List<int>()).ToArray();

        /// <summary>False when the track has this tick already (a frame sent twice), unless a tick can have several samples.</summary>
        public bool Start(uint tick, bool several = false)
        {
            if (Ticks.Count > 0 && (Ticks[^1] > (int)tick || Ticks[^1] == (int)tick && !several))
                return false;
            Ticks.Add((int)tick);
            return true;
        }

        public void Add(int column, int value) => Columns[column].Add(value);

        public void AddPosition(int column, Vec3 v)
        {
            Columns[column].Add(Scale(v.X, ReplaySegment.PositionScale));
            Columns[column + 1].Add(Scale(v.Y, ReplaySegment.PositionScale));
            Columns[column + 2].Add(Scale(v.Z, ReplaySegment.PositionScale));
        }

        /// <summary>Angles go on past a full turn, so that a turn through north is no jump.</summary>
        public void AddRotation(int column, Vec3 v)
        {
            AddAngle(Columns[column], v.X);
            AddAngle(Columns[column + 1], v.Y);
            AddAngle(Columns[column + 2], v.Z);
        }

        public void AddAngle(int column, float degrees) => AddAngle(Columns[column], degrees);

        private static void AddAngle(List<int> values, float degrees)
        {
            var value = Scale(degrees, ReplaySegment.RotationScale);
            if (values.Count > 0)
            {
                var last = values[^1];
                value = last + (int)Math.IEEERemainder((double)value - last, FullTurn);
            }

            values.Add(value);
        }

        /// <summary>The values of the sample before again (or zeros), for a field that means nothing now.</summary>
        public void Repeat(int column, int count)
        {
            for (var i = column; i < column + count; i++)
                Columns[i].Add(Columns[i].Count > 0 ? Columns[i][^1] : 0);
        }

        public ReplayTrack Build() => new() { Key = Key, Ticks = [.. Ticks], Columns = Columns.Select(c => c.ToArray()).ToArray() };
    }

    private readonly record struct Pose(uint Tick, Vec3 Position, (Vec3 Right, Vec3 Up, Vec3 Forward) Axes);

    private readonly List<string> _strings = [];
    private readonly Dictionary<string, int> _stringIndex = new(StringComparer.Ordinal);
    private readonly Dictionary<(ReplayTrackKind, int, int, int), Track> _tracks = new();
    private readonly List<(Track Trace, Track[] Targets)> _traces = [];

    private readonly Dictionary<uint, Pose[]> _poses;
    private readonly Dictionary<int, (uint Tick, uint Root)> _roots = new();
    private readonly List<(uint Tick, AdminAimState Aim)> _aims = [];
    private readonly List<EvWeaponFire> _shots = [];

    public uint FirstTick { get; }

    /// <param name="previous">The buffer before this one: the shots of its last ticks can still come.</param>
    public ReplayBuffer(uint firstTick, ReplayBuffer? previous = null)
    {
        FirstTick = firstTick;
        _poses = previous?._poses ?? new Dictionary<uint, Pose[]>();
    }

    private int String(string text)
    {
        if (!_stringIndex.TryGetValue(text, out var index))
        {
            index = _strings.Count;
            _strings.Add(text);
            _stringIndex[text] = index;
        }

        return index;
    }

    private Track Get(ReplayTrackKind kind, params ReadOnlySpan<int> key)
    {
        var id = (kind, key[0], key.Length > 1 ? key[1] : 0, key.Length > 2 ? key[2] : 0);
        if (!_tracks.TryGetValue(id, out var track))
            _tracks[id] = track = new Track(key.ToArray(), ReplaySegment.Layout[(int)kind].Columns);
        return track;
    }

    private static int Scale(float value, float scale) => (int)Math.Round((double)value * scale);

    private static Vec3 Rounded(Vec3 v, float scale) =>
        new(Scale(v.X, scale) / scale, Scale(v.Y, scale) / scale, Scale(v.Z, scale) / scale);

    public void Add(VehicleStream stream)
    {
        foreach (var v in stream.Vehicles)
        {
            // The engine's pooled vehicles: no armour, at 0/0/0
            if (v.NetId == 0 || v.Health < 0 || v.Position is { X: 0, Y: 0, Z: 0 })
                continue;

            var track = Get(ReplayTrackKind.Vehicle, (int)v.NetId, String(v.Template));
            if (!track.Start(stream.Tick))
                continue;
            track.AddPosition(0, v.Position);
            track.AddRotation(3, v.Rotation);
            track.Add(6, Scale(v.Health, ReplaySegment.HealthScale));
            track.Add(7, v.Team);

            // The pose the reader will have, so that what is relative to it comes back exactly
            if (!_poses.TryGetValue(v.NetId, out var poses))
                _poses[v.NetId] = poses = new Pose[PoseTicks];
            poses[stream.Tick % PoseTicks] = new Pose(stream.Tick, Rounded(v.Position, ReplaySegment.PositionScale),
                ReplayPose.Axes(Rounded(v.Rotation, ReplaySegment.RotationScale)));
        }
    }

    public void Add(PlayerStream stream)
    {
        foreach (var (id, p) in stream.Players)
        {
            var track = Get(ReplayTrackKind.Player, id);
            if (!track.Start(stream.Tick))
                continue;
            var seated = (p.Flags & AdminPlayerState.FlagSeated) != 0 && p.IsAlive;
            track.Add(0, p.Team);
            track.Add(1, p.Life);
            track.Add(2, p.Flags);
            track.Add(3, (int)p.RootNetId);
            track.Add(4, p.Seat);
            track.Add(5, p.ViewMode);
            track.Add(6, p.LagMs);
            track.Add(7, p.Ping);
            if (seated || !p.IsAlive)
            {
                track.Repeat(8, 6);
            }
            else
            {
                track.AddPosition(8, p.Position);
                track.AddRotation(11, p.Rotation);
            }

            _roots[id] = (stream.Tick, seated ? p.RootNetId : 0);
        }
    }

    public void Add(ProjectileStream stream)
    {
        foreach (var p in stream.Projectiles)
        {
            var track = Get(ReplayTrackKind.Projectile, (int)p.Id, String(p.Template), p.Owner);
            if (!track.Start(stream.Tick))
                continue;
            track.AddPosition(0, p.Position);
            track.AddRotation(3, p.Rotation);
        }
    }

    public void Add(AimStream stream)
    {
        foreach (var aim in stream.Aims)
            _aims.Add((stream.Tick, aim));
    }

    public void Add(EvWeaponFire shot) => _shots.Add(shot);

    /// <summary>Where a gunner's camera was and the way to the point under the crosshair.</summary>
    public void Add(EvTvAim aim)
    {
        var way = Minus(aim.Point, aim.Eye);
        var distance = Math.Sqrt((double)way.X * way.X + (double)way.Y * way.Y + (double)way.Z * way.Z);
        if (!double.IsFinite(distance) || distance < 0.01 || distance > MaxDistance)
            return;
        var track = Get(ReplayTrackKind.TvAim, aim.Player);
        if (!track.Start(aim.Tick, several: true))
            return;
        track.AddPosition(0, aim.Eye);
        track.AddAngle(3, (float)(Math.Atan2(way.X, way.Z) * 180 / Math.PI));
        track.AddAngle(4, (float)(-Math.Asin(Math.Clamp(way.Y / distance, -1, 1)) * 180 / Math.PI));
        track.Add(5, Scale((float)distance, ReplaySegment.DistanceScale));
    }

    /// <summary>A missile's flight, with where every target was tested. Its other facts are the "trace" event's.</summary>
    public void Add(EvProjectileTrace e)
    {
        var trace = new Track([(int)e.Id, String(e.Template), e.Shooter], ReplaySegment.Layout[(int)ReplayTrackKind.Trace].Columns);
        var targets = e.Targets.Select(t => new Track([_traces.Count, (int)t.NetId, String(t.Template)],
            ReplaySegment.Layout[(int)ReplayTrackKind.TraceTarget].Columns)).ToArray();
        for (var k = 0; k < e.Samples.Count; k++)
        {
            var sample = e.Samples[k];
            var tick = e.FirstTick + (uint)k;
            trace.Start(tick);
            trace.AddPosition(0, sample.Position);
            trace.Add(3, Scale(sample.Lag, 1000));
            for (var t = 0; t < targets.Length; t++)
            {
                targets[t].Start(tick);
                targets[t].AddPosition(0, sample.Targets[t].TestedPosition);
                targets[t].AddRotation(3, sample.Targets[t].TestedRotation);
            }
        }

        _traces.Add((trace, targets));
    }

    private Pose? PoseOf(uint root, uint tick) =>
        root != 0 && _poses.TryGetValue(root, out var poses) && poses[tick % PoseTicks] is var pose && pose.Tick == tick && tick != 0 ? pose : null;

    /// <summary>Every frame of the ticks before <paramref name="tick"/> has come: places what waited for them.</summary>
    public void CloseTick()
    {
        foreach (var (tick, aim) in _aims)
        {
            var track = Get(ReplayTrackKind.Aim, aim.Player);
            if (!track.Start(tick))
                continue;
            var pose = _roots.TryGetValue(aim.Player, out var root) && root.Tick == tick ? PoseOf(root.Root, tick) : null;
            track.Add(0, pose == null ? 0 : 1);
            track.Add(1, aim.Flags);
            AddTransform(track, 2, (aim.Flags & AdminAimState.FlagCamera) != 0, pose, aim.CameraPosition, aim.CameraRotation);
            AddTransform(track, 8, (aim.Flags & AdminAimState.FlagWeapon) != 0, pose, aim.WeaponPosition, aim.WeaponRotation);
        }

        _aims.Clear();

        foreach (var shot in _shots)
        {
            var track = Get(ReplayTrackKind.Shot, shot.Shooter, String(shot.Weapon), String(shot.Projectile));
            if (!track.Start(shot.Tick))
                continue;
            var pose = PoseOf(shot.RootNetId, shot.Tick);
            var (origin, velocity) = pose is { } p
                ? (ReplayPose.ToLocal(p.Axes, Minus(shot.Origin, p.Position)), ReplayPose.ToLocal(p.Axes, shot.Velocity))
                : (shot.Origin, shot.Velocity);
            track.Add(0, (int)shot.RootNetId);
            track.Add(1, pose == null ? 0 : 1);
            track.Add(2, shot.Rounds);
            track.AddPosition(3, origin);
            track.Add(6, Scale(velocity.X, ReplaySegment.VelocityScale));
            track.Add(7, Scale(velocity.Y, ReplaySegment.VelocityScale));
            track.Add(8, Scale(velocity.Z, ReplaySegment.VelocityScale));
        }

        _shots.Clear();
    }

    private static void AddTransform(Track track, int column, bool set, Pose? pose, Vec3 position, Vec3 rotation)
    {
        if (!set)
        {
            track.Repeat(column, 6);
        }
        else if (pose is { } p)
        {
            track.AddPosition(column, ReplayPose.ToLocal(p.Axes, Minus(position, p.Position)));
            track.AddRotation(column + 3, ReplayPose.ToLocalRotation(p.Axes, rotation));
        }
        else
        {
            track.AddPosition(column, position);
            track.AddRotation(column + 3, rotation);
        }
    }

    private static Vec3 Minus(Vec3 a, Vec3 b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);

    public ReplaySegment Build(uint lastTick)
    {
        var segment = new ReplaySegment { FirstTick = FirstTick, LastTick = lastTick, Strings = _strings };
        foreach (var ((kind, _, _, _), track) in _tracks)
            segment[kind].Add(track.Build());
        foreach (var (trace, targets) in _traces)
        {
            segment[ReplayTrackKind.Trace].Add(trace.Build());
            segment[ReplayTrackKind.TraceTarget].AddRange(targets.Select(t => t.Build()));
        }

        return segment;
    }
}
