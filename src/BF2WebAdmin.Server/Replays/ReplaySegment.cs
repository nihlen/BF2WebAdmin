using System.Text;
using BF2WebAdmin.Server.AdminChannel;

namespace BF2WebAdmin.Server.Replays;

/// <summary>
/// One thing's samples in a segment: the ticks they were taken at (ascending) and a column of integers per field.
/// <see cref="Key"/> tells which thing: its meaning depends on the kind of track.
/// </summary>
public sealed class ReplayTrack
{
    public required int[] Key { get; init; }
    public required int[] Ticks { get; init; }
    public required int[][] Columns { get; init; }
    public int Count => Ticks.Length;
}

public enum ReplayTrackKind
{
    Vehicle,
    Player,
    Aim,
    Projectile,
    Shot,
    TvAim,
    Trace,
    TraceTarget,
}

/// <summary>
/// Up to a minute of a recording: tracks by kind, over a table of strings. The numbers are integers in the units below;
/// <see cref="Encode"/> loses nothing. Each segment starts its probabilities over, so it can be read on its own.
/// </summary>
public sealed class ReplaySegment
{
    /// <summary>
    /// Positions are in 5 mm, rotations in 1/100 degree, health in 1/1000, muzzle velocities in 0.1 m/s, how far away the
    /// point under a crosshair is in 0.1 m. A reader takes them from the head (<see cref="ReplayScale"/>), so a later version
    /// can change them.
    /// </summary>
    public const float PositionScale = 200, RotationScale = 100, HealthScale = 1000, VelocityScale = 10, DistanceScale = 10;

    /// <summary>
    /// Per kind the number of key values and of columns.
    /// Vehicle: id, template | position 3, rotation 3, health, team.
    /// Player: id | team, life, flags, root, seat, view, lag, ping, position 3, rotation 3.
    /// Aim: player | relative, flags, camera position 3, camera rotation 3, weapon position 3, weapon rotation 3.
    /// Projectile: id, template, owner | position 3, rotation 3.
    /// Shot: shooter, weapon, projectile | root, relative, rounds, origin 3, velocity 3.
    /// TvAim: player | camera position 3, yaw and pitch from there to the point under the
    /// crosshair, distance to it. A sample per message of the player's game: a tick can have several.
    /// Trace: id, template, shooter | position 3, lag ms. In the order of the EVNT chunk's "trace" events.
    /// TraceTarget: index of its trace, root, template | tested position 3, tested rotation 3.
    /// </summary>
    public static readonly (int Keys, int Columns)[] Layout = [(2, 8), (1, 14), (1, 14), (3, 6), (3, 9), (1, 6), (3, 4), (3, 6)];

    public uint FirstTick { get; init; }
    public uint LastTick { get; init; }
    public List<string> Strings { get; init; } = [];
    public List<ReplayTrack>[] Tracks { get; } = Layout.Select(_ => new List<ReplayTrack>()).ToArray();

    public List<ReplayTrack> this[ReplayTrackKind kind] => Tracks[(int)kind];

    public byte[] Encode()
    {
        var coder = new RangeEncoder();
        Code(coder, this);
        var coded = coder.Finish();
        var payload = new byte[8 + coded.Length];
        BitConverter.TryWriteBytes(payload.AsSpan(0), FirstTick);
        BitConverter.TryWriteBytes(payload.AsSpan(4), LastTick);
        coded.CopyTo(payload, 8);
        return payload;
    }

    public static ReplaySegment Decode(ReadOnlyMemory<byte> payload)
    {
        var segment = new ReplaySegment
        {
            FirstTick = BitConverter.ToUInt32(payload.Span),
            LastTick = BitConverter.ToUInt32(payload.Span[4..]),
        };
        Code(new RangeDecoder(payload[8..]), segment);
        return segment;
    }

    /// <summary>Both directions: a decoder starts with an empty segment and fills it.</summary>
    private static void Code(SymbolCoder c, ReplaySegment s)
    {
        var decoding = c is RangeDecoder;
        var counts = new IntModel();
        var bytes = new IntModel();

        var strings = c.Unsigned(counts, s.Strings.Count);
        for (var i = 0; i < strings; i++)
        {
            var text = decoding ? [] : Encoding.UTF8.GetBytes(s.Strings[i]);
            var length = c.Unsigned(counts, text.Length);
            if (decoding)
                text = new byte[length];
            for (var k = 0; k < length; k++)
                text[k] = (byte)c.Raw(text[k], 8);
            if (decoding)
                s.Strings.Add(Encoding.UTF8.GetString(text));
        }

        for (var kind = 0; kind < Layout.Length; kind++)
        {
            var (keyCount, columnCount) = Layout[kind];
            var tracks = s.Tracks[kind];
            var keyModel = new IntModel();
            var tickModel = new IntModel();
            var models = Enumerable.Range(0, columnCount).Select(_ => new IntModel()).ToArray();
            var n = c.Unsigned(counts, tracks.Count);
            for (var t = 0; t < n; t++)
            {
                var track = decoding ? null : tracks[t];
                var key = new int[keyCount];
                for (var k = 0; k < keyCount; k++)
                    key[k] = c.Unsigned(keyModel, track?.Key[k] ?? 0);

                var count = c.Unsigned(counts, track?.Count ?? 0);
                var ticks = new int[count];
                for (var i = 0; !decoding && i < count; i++)
                    ticks[i] = track!.Ticks[i] - (int)s.FirstTick;
                c.Column(tickModel, ticks);
                for (var i = 0; decoding && i < count; i++)
                    ticks[i] += (int)s.FirstTick;

                var columns = new int[columnCount][];
                for (var k = 0; k < columnCount; k++)
                {
                    columns[k] = decoding ? new int[count] : track!.Columns[k];
                    c.Column(models[k], columns[k]);
                }

                if (decoding)
                    tracks.Add(new ReplayTrack { Key = key, Ticks = ticks, Columns = columns });
            }
        }
    }
}

/// <summary>
/// Poses in a vehicle's frame. A rotation is yaw, pitch and roll in degrees as on the wire; its axes are x right, y up,
/// z forward: at yaw 0 the vehicle looks north (+z), at 90 east (+x); positive pitch is nose down, positive roll banks
/// left (viewer/coords.ts's rotToQuaternion).
/// </summary>
public static class ReplayPose
{
    /// <summary>The rotation's matrix as its right, up and forward vectors in the world.</summary>
    public static (Vec3 Right, Vec3 Up, Vec3 Forward) Axes(Vec3 rotation)
    {
        const double d = Math.PI / 180;
        var (sy, cy) = Math.SinCos(rotation.X * d);
        var (sp, cp) = Math.SinCos(rotation.Y * d);
        var (sr, cr) = Math.SinCos(rotation.Z * d);
        // Yaw about y, then pitch about the right, then roll about the forward axis
        return (
            new Vec3((float)(cy * cr + sy * sp * sr), (float)(cp * sr), (float)(-sy * cr + cy * sp * sr)),
            new Vec3((float)(-cy * sr + sy * sp * cr), (float)(cp * cr), (float)(sy * sr + cy * sp * cr)),
            new Vec3((float)(sy * cp), (float)-sp, (float)(cy * cp)));
    }

    public static Vec3 ToLocal((Vec3 Right, Vec3 Up, Vec3 Forward) axes, Vec3 v) => new(Dot(axes.Right, v), Dot(axes.Up, v), Dot(axes.Forward, v));

    public static Vec3 ToWorld((Vec3 Right, Vec3 Up, Vec3 Forward) axes, Vec3 v) => new(
        axes.Right.X * v.X + axes.Up.X * v.Y + axes.Forward.X * v.Z,
        axes.Right.Y * v.X + axes.Up.Y * v.Y + axes.Forward.Y * v.Z,
        axes.Right.Z * v.X + axes.Up.Z * v.Y + axes.Forward.Z * v.Z);

    /// <summary>The world rotation in the frame of <paramref name="axes"/>, as yaw, pitch and roll.</summary>
    public static Vec3 ToLocalRotation((Vec3 Right, Vec3 Up, Vec3 Forward) axes, Vec3 rotation)
    {
        var world = Axes(rotation);
        return Rotation(ToLocal(axes, world.Right), ToLocal(axes, world.Up), ToLocal(axes, world.Forward));
    }

    public static Vec3 ToWorldRotation((Vec3 Right, Vec3 Up, Vec3 Forward) axes, Vec3 local)
    {
        var l = Axes(local);
        return Rotation(ToWorld(axes, l.Right), ToWorld(axes, l.Up), ToWorld(axes, l.Forward));
    }

    private static Vec3 Rotation(Vec3 right, Vec3 up, Vec3 forward)
    {
        const double d = 180 / Math.PI;
        var pitch = Math.Asin(Math.Clamp(-forward.Y, -1.0, 1.0));
        // Straight up or down yaw and roll turn about the same axis: all of it is yaw
        if (Math.Abs(forward.Y) > 0.999999)
            return new Vec3((float)(Math.Atan2(-right.Z, right.X) * d), (float)(pitch * d), 0);
        return new Vec3((float)(Math.Atan2(forward.X, forward.Z) * d), (float)(pitch * d), (float)(Math.Atan2(right.Y, up.Y) * d));
    }

    private static float Dot(Vec3 a, Vec3 b) => a.X * b.X + a.Y * b.Y + a.Z * b.Z;
}
