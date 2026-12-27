using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using BF2WebAdmin.Common.Entities.Game;
using BF2WebAdmin.Server.AdminChannel;
using BF2WebAdmin.Server.Entities;
using BF2WebAdmin.Server.Modules.Heli2v2;
using BF2WebAdmin.Server.Replays;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Xunit;

namespace BF2WebAdmin.Tests;

/// <summary>Match replay files (Replays/): the coder, the segments, the recorder and the store.</summary>
public sealed class MatchReplayTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "bf2r-" + Guid.NewGuid().ToString("N"));

    public void Dispose()
    {
        if (Directory.Exists(_directory))
            Directory.Delete(_directory, recursive: true);
    }

    private ReplayStore Store(ReplaySettings? settings = null, TimeProvider? time = null)
    {
        settings ??= new ReplaySettings();
        settings.Directory = _directory;
        return new ReplayStore(Options.Create(settings), NullLogger<ReplayStore>.Instance, time ?? TimeProvider.System);
    }

    private static GameServer Server(ReplayStore store) => new(new BF2WebAdmin.Server.ServerInfo { ServerId = "127.0.0.1:16569", IsTestServer = true },
        IPAddress.Loopback, new ServiceCollection().AddLogging().AddSingleton(store).BuildServiceProvider(), CancellationToken.None);

    // ---------------------------------------------------------------- the coder

    [Fact]
    public void IntegersOfEverySizeComeBack()
    {
        var random = new Random(1);
        int[] values = [0, 1, -1, 2, -2, 3, 7, 8, -1000, 65535, 1 << 30, int.MaxValue, int.MinValue, int.MinValue + 1,
            .. Enumerable.Range(0, 5000).Select(i => random.Next(int.MinValue, int.MaxValue) >> random.Next(32))];
        var encoder = new RangeEncoder();
        var model = new IntModel();
        for (var i = 0; i < values.Length; i++)
            encoder.Signed(model, i % 16, values[i]);
        encoder.Raw(0x2A5, 10);

        var decoder = new RangeDecoder(encoder.Finish());
        model = new IntModel();
        for (var i = 0; i < values.Length; i++)
            Assert.Equal(values[i], decoder.Signed(model, i % 16, 0));
        Assert.Equal(0x2A5u, decoder.Raw(0, 10));
    }

    public static TheoryData<int[]> Columns => new()
    {
        Array.Empty<int>(),
        new[] { -7 },
        Enumerable.Repeat(12345, 1800).ToArray(),
        Enumerable.Range(0, 1800).Select(i => (int)(20000 * Math.Sin(i / 90.0))).ToArray(),
        Enumerable.Range(0, 1800).Select(i => i % 600 == 0 ? int.MaxValue : i % 601 == 0 ? int.MinValue : i).ToArray(),
    };

    [Theory, MemberData(nameof(Columns))]
    public void ColumnsComeBack(int[] column)
    {
        var encoder = new RangeEncoder();
        encoder.Column(new IntModel(), [.. column]);
        var decoded = new int[column.Length];
        new RangeDecoder(encoder.Finish()).Column(new IntModel(), decoded);
        Assert.Equal(column, decoded);
    }

    [Fact]
    public void ASmoothColumnTakesFewBits()
    {
        var column = Enumerable.Range(0, 1800).Select(i => (int)(20000 * Math.Sin(i / 90.0))).ToArray();
        var encoder = new RangeEncoder();
        encoder.Column(new IntModel(), column);
        Assert.InRange(encoder.Finish().Length, 1, 1800 * 3 / 8);
    }

    // ---------------------------------------------------------------- poses

    [Fact]
    public void ARotationInAVehiclesFrameComesBack()
    {
        var random = new Random(2);
        Vec3 Rotation() => new(random.Next(-179, 180), random.Next(-85, 86), random.Next(-179, 180));
        for (var i = 0; i < 500; i++)
        {
            var axes = ReplayPose.Axes(Rotation());
            var world = Rotation();
            var back = ReplayPose.Axes(ReplayPose.ToWorldRotation(axes, ReplayPose.ToLocalRotation(axes, world)));
            var expected = ReplayPose.Axes(world);
            Assert.InRange(Distance(back.Forward, expected.Forward) + Distance(back.Up, expected.Up) + Distance(back.Right, expected.Right), 0, 0.002);
        }
    }

    [Theory]
    [InlineData(0, 0, 0, 0, 0, 1)] // north is +z
    [InlineData(90, 0, 0, 1, 0, 0)] // east is +x
    [InlineData(0, 90, 0, 0, -1, 0)] // a positive pitch is nose down
    public void TheForwardAxisFollowsTheWire(float yaw, float pitch, float roll, float x, float y, float z) =>
        Assert.InRange(Distance(ReplayPose.Axes(new Vec3(yaw, pitch, roll)).Forward, new Vec3(x, y, z)), 0, 1e-5);

    private static double Distance(Vec3 a, Vec3 b) => Math.Sqrt(Math.Pow(a.X - b.X, 2) + Math.Pow(a.Y - b.Y, 2) + Math.Pow(a.Z - b.Z, 2));

    // ---------------------------------------------------------------- the recorder

    private const uint Heli = 77, FirstTick = 5000;

    private static Vec3 PositionAt(uint tick) => new(300 * MathF.Sin(tick / 100f), 200 + 20 * MathF.Sin(tick / 37f), 300 * MathF.Cos(tick / 100f));

    // Turns through north over and over
    private static Vec3 RotationAt(uint tick) => new((tick * 1.7f + 180) % 360 - 180, 10 * MathF.Sin(tick / 20f), 25 * MathF.Sin(tick / 15f));

    private static AdminPlayerState Seated(uint tick) => new(1, 0, AdminPlayerState.LifeAlive, AdminPlayerState.FlagSeated, 50, Heli, 12, 1,
        PositionAt(tick), RotationAt(tick), default, 1, AdminPlayerState.ViewInside, 90);

    /// <summary>One tick's frames as the module sends them; the aim comes before the vehicles, which must not matter.</summary>
    private static async Task TickAsync(GameServer server, uint tick)
    {
        var axes = ReplayPose.Axes(RotationAt(tick));
        var camera = ReplayPose.ToWorld(axes, new Vec3(0, 1.5f, 4));
        var p = PositionAt(tick);
        var eye = new Vec3(p.X + camera.X, p.Y + camera.Y, p.Z + camera.Z);
        await server.Applier.OnMessageAsync(null!, new PlayerStream(tick, tick / 30.0, [(3, Seated(tick))]));
        await server.Applier.OnMessageAsync(null!, new AimStream(tick, tick / 30.0, [new AdminAimState(3, 3, eye, RotationAt(tick), eye, RotationAt(tick))]));
        await server.Applier.OnMessageAsync(null!, new VehicleStream(tick, tick / 30.0,
            [new AdminVehicleState(Heli, 12, "ahe_ah1z", 1, 0, p, RotationAt(tick), default, 0.75f, 2, 3)]));
        await server.Applier.OnMessageAsync(null!, new ProjectileStream(tick, tick / 30.0, tick % 300 < 60
            ? [new AdminProjectileState(0x10005, "hydra_70", 3, 1, 0, 0, new Vec3(tick % 300, 200, 5), default, default, 1)]
            : []));
    }

    private static async Task<GameServer> WithPlayerAsync(ReplayStore store)
    {
        var server = Server(store);
        var info = new AdminPlayerInfo(3, "gunner", AdminPlayerInfo.FlagConnected, 0, "", "", new AdminPlayerScore(0, 0, 0, 0, 0, -1), Seated(FirstTick));
        await server.Applier.OnMessageAsync(null!, new Snapshot(1, 10, FirstTick - 1, 30, new AdminGameState(1, 3, -1, 100, 100, 10, 0, 0, 0), [info], [], [], []));
        return server;
    }

    private static Round MakeRound(GameServer server) => new()
    {
        Id = Guid.NewGuid(), MatchId = Guid.NewGuid(), RoundStart = DateTime.UtcNow,
        Players = [new RoundPlayer(server.Players.Single(), "team", Guid.NewGuid()) { TeamId = 1 }],
    };

    private (ReplayHead Head, List<ReplaySegment> Segments, List<JsonNode> Events, ReplayFoot? Foot) Read()
    {
        using var file = new FileStream(Directory.GetFiles(_directory, "*.bf2r", SearchOption.AllDirectories).Single(), FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        var chunks = ReplayFile.ReadChunks(file).ToList();
        return (ReplayFile.ReadJson<ReplayHead>(chunks[0].Payload),
            chunks.Where(c => c.Type == ReplayFile.Segment).Select(c => ReplaySegment.Decode(c.Payload)).ToList(),
            chunks.Where(c => c.Type == ReplayFile.Events).SelectMany(c => ReplayFile.ReadJson<JsonArray>(c.Payload)).Select(e => e!).ToList(),
            chunks.Where(c => c.Type == ReplayFile.Foot).Select(c => ReplayFile.ReadJson<ReplayFoot>(c.Payload)).SingleOrDefault());
    }

    [Fact]
    public async Task ARecordedMatchHasEveryTickToTheCentimetre()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        var round = MakeRound(server);
        var tick = FirstTick;

        await TickAsync(server, tick++);
        Assert.False(server.Recorder.IsActive);
        server.Recorder.Arm();
        Assert.Equal("armed", server.Recorder.Status.State);
        // Ten seconds of ready lines; the last twenty would be kept
        var firstRecorded = tick;
        for (; tick < firstRecorded + 300; tick++)
            await TickAsync(server, tick);

        server.Recorder.OnRoundStart(round);
        for (; tick < firstRecorded + 4000; tick++)
        {
            await TickAsync(server, tick);
            if (tick % 10 == 0)
                await server.Applier.OnMessageAsync(null!, new EvWeaponFire(1, tick, 3, Heli, "ahe_gun", "ahe_bullet", 2, PositionAt(tick), new Vec3(0, 0, 900)));
        }

        await server.Applier.OnMessageAsync(null!, new EvKill(2, tick, 3, -1, KillKind.NoAttacker, "", 1, Heli, "ahe_ah1z", default, 0, 0, "", default, []));
        round.WinningTeamId = 2;
        server.Recorder.OnRoundEnd(round);
        server.Recorder.OnMatchEnd();
        for (var end = tick + 400; tick < end; tick++)
            await TickAsync(server, tick);
        await server.Recorder.LastWrite;

        Assert.Equal("idle", server.Recorder.Status.State);
        var (head, segments, events, foot) = Read();
        Assert.Equal(firstRecorded, head.StartTick);
        Assert.Equal(round.MatchId, head.MatchId);

        // Every tick is there once, across segments, and so is the pose
        var vehicles = segments.SelectMany(s => s[ReplayTrackKind.Vehicle]).ToList();
        Assert.Equal(Enumerable.Range((int)head.StartTick, vehicles.Sum(v => v.Count)), vehicles.SelectMany(v => v.Ticks));
        Assert.InRange(vehicles.Sum(v => v.Count), 3999, 4300);
        foreach (var v in vehicles)
            for (var i = 0; i < v.Count; i++)
            {
                var expected = PositionAt((uint)v.Ticks[i]);
                Assert.InRange(Distance(new Vec3(v.Columns[0][i] / 200f, v.Columns[1][i] / 200f, v.Columns[2][i] / 200f), expected), 0, 0.005);
                Assert.InRange(Distance(ReplayPose.Axes(new Vec3(v.Columns[3][i] / 100f, v.Columns[4][i] / 100f, v.Columns[5][i] / 100f)).Forward,
                    ReplayPose.Axes(RotationAt((uint)v.Ticks[i])).Forward), 0, 0.001);
                Assert.Equal(750, v.Columns[6][i]);
            }

        // The camera is in the helicopter's frame, so it stands still there
        var aims = segments.SelectMany(s => s[ReplayTrackKind.Aim]).ToList();
        Assert.All(aims, a =>
        {
            Assert.All(a.Columns[0], relative => Assert.Equal(1, relative));
            Assert.All(a.Columns[2], x => Assert.InRange(x, -2, 2));
            Assert.All(a.Columns[3], y => Assert.InRange(y, 298, 302));
            Assert.All(a.Columns[4], z => Assert.InRange(z, 798, 802));
        });

        Assert.Equal(370, segments.SelectMany(s => s[ReplayTrackKind.Shot]).Sum(s => s.Count));
        Assert.All(segments.SelectMany(s => s[ReplayTrackKind.Shot]), s => Assert.All(s.Columns[1], relative => Assert.Equal(1, relative)));
        Assert.Contains(segments, s => s.Strings.Contains("hydra_70"));

        Assert.Equal(["join", "roundStart", "kill", "roundEnd"], events.Select(e => (string)e["k"]!));
        var recordedRound = Assert.Single(foot!.Rounds);
        Assert.Equal((2, 1), (recordedRound.Winner, recordedRound.Number));
        Assert.Equal(1, Assert.Single(recordedRound.Players).Seat);
        Assert.DoesNotContain("name:", Assert.Single(foot.Players).Hash);

        var summary = Assert.Single(store.List());
        Assert.NotNull(summary.EndedAt);
        // A store that starts now finds the same in the file
        Assert.Equal(summary.DurationSeconds, Assert.Single(Store().List()).DurationSeconds);
    }

    [Fact]
    public async Task AMissilesTestedPosesComeBack()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        server.Recorder.Start("manual");
        var tick = FirstTick;
        for (; tick < FirstTick + 100; tick++)
            await TickAsync(server, tick);
        await server.Applier.OnMessageAsync(null!, new EvProjectileCollision(1, FirstTick + 70, 1852, "agm114_hellfire_tv", 3, EvProjectileCollision.KindObject,
            EvProjectileCollision.FlagRewound, 1799, 0, "ahe_z10", "tail", -1, new Vec3(1, 2, 3), default, default, 0, 0.1f, default, default, default, default));
        await server.Applier.OnMessageAsync(null!, new EvProjectileTrace(1, FirstTick + 90, 1852, "agm114_hellfire_tv", 3, FirstTick + 40, 2,
            [new AdminTraceTarget(1799, "ahe_z10")],
            [.. Enumerable.Range(0, 40).Select(k => new AdminTraceSample(new Vec3(0, 100, 4 * k), default, 0.15f,
                [new AdminTracePose(default, default, new Vec3(3, 100, 14 + k), new Vec3(178 + k, 0, 0))]))]));
        await TickAsync(server, tick);
        Assert.True(server.Recorder.Stop());
        await server.Recorder.LastWrite;

        var (_, segments, events, _) = Read();
        var target = Assert.Single(segments.SelectMany(s => s[ReplayTrackKind.TraceTarget]));
        Assert.Equal((14 + 39) * 200, target.Columns[2][39]);
        Assert.Equal((178 + 39) * 100, target.Columns[3][39]);
        Assert.Equal("hit", (string)events.Single(e => (string)e["k"]! == "trace")["outcome"]!);
    }

    [Fact]
    public async Task EveryMessageOfAGunnersCrosshairIsKept()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        server.Recorder.Start("manual");
        var tick = FirstTick;
        await TickAsync(server, tick++);
        await TickAsync(server, tick);
        // Two in one tick, across north and down to the ground, and two that are no direction
        var eye = new Vec3(10, 220, -30);
        Vec3[] points = [new(5, 200, 70), new(15, 199, 71), eye, new(float.NaN, 0, 0)];
        foreach (var point in points)
            await server.Applier.OnMessageAsync(null!, new EvTvAim(1, tick, 3, Heli, eye, point));
        await TickAsync(server, tick + 1);
        Assert.True(server.Recorder.Stop());
        await server.Recorder.LastWrite;

        var (head, segments, _, _) = Read();
        Assert.Equal(ReplaySegment.DistanceScale, head.Scale.Distance);
        var track = Assert.Single(segments.SelectMany(s => s[ReplayTrackKind.TvAim]));
        Assert.Equal([3], track.Key);
        Assert.Equal([(int)tick, (int)tick], track.Ticks);
        for (var i = 0; i < 2; i++)
        {
            var c = track.Columns;
            Assert.Equal((2000, 44000, -6000), (c[0][i], c[1][i], c[2][i]));
            var forward = ReplayPose.Axes(new Vec3(c[3][i] / 100f, c[4][i] / 100f, 0)).Forward;
            var distance = c[5][i] / 10f;
            Assert.InRange(Distance(new Vec3(eye.X + forward.X * distance, eye.Y + forward.Y * distance, eye.Z + forward.Z * distance), points[i]), 0, 0.08);
        }
    }

    [Fact]
    public async Task ASpotAndTheRadioMessagesOfThePlayersAreRecorded_WhatTheGameSaysForThemIsNot()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        server.Recorder.Start("manual");
        await TickAsync(server, FirstTick);
        await server.Applier.OnMessageAsync(null!, new EvSpotted(1, FirstTick, 3, Heli, 210.456f, -112));
        await server.Applier.OnMessageAsync(null!, new EvRadio(2, FirstTick + 1, 3, 117, 1));
        await server.Applier.OnMessageAsync(null!, new EvRadio(3, FirstTick + 1, 3, 112, 1));
        await server.Applier.OnMessageAsync(null!, new EvRadio(4, FirstTick + 1, 3, 14, 10));
        await TickAsync(server, FirstTick + 1);
        Assert.True(server.Recorder.Stop());
        await server.Recorder.LastWrite;

        var said = Read().Events.Where(e => (string)e["k"]! is "spot" or "radio").Select(e => e.ToJsonString()).ToList();
        Assert.Equal(
        [
            $$"""{"t":{{FirstTick}},"k":"spot","player":3,"root":{{Heli}},"x":210.46,"z":-112}""",
            $$"""{"t":{{FirstTick + 1}},"k":"radio","player":3,"say":"spotted"}""",
            $$"""{"t":{{FirstTick + 1}},"k":"radio","player":3,"say":"roger"}""",
        ], said);
    }

    /// <summary>The web UI's format.test.ts reads the same file with the browser's decoder and expects the same numbers.</summary>
    [Fact]
    public void TheGoldenReplayReadsAsItWasRecorded()
    {
        using var file = File.OpenRead(Path.Combine(AppContext.BaseDirectory, "Fixtures", "replay-v1.bf2r"));
        var chunks = ReplayFile.ReadChunks(file).ToList();
        var segments = chunks.Where(c => c.Type == ReplayFile.Segment).Select(c => ReplaySegment.Decode(c.Payload)).ToList();
        var vehicles = segments.SelectMany(s => s[ReplayTrackKind.Vehicle]).ToList();
        Assert.Equal(17148, vehicles.Sum(v => v.Count));
        Assert.Equal(406401983, vehicles.Sum(v => v.Columns.Take(3).Sum(c => c.Sum(x => (long)x))));
        Assert.Equal(11560, segments.Sum(s => s[ReplayTrackKind.Aim].Sum(t => t.Count)));
        Assert.Equal(11, segments.Sum(s => s[ReplayTrackKind.Shot].Sum(t => t.Count)));
        Assert.Equal(744, segments.Sum(s => s[ReplayTrackKind.TvAim].Sum(t => t.Count)));
        Assert.Equal(1798522, segments.Sum(s => s[ReplayTrackKind.TvAim].Sum(t => t.Columns[5].Sum(x => (long)x))));
        Assert.Equal(10, segments.Sum(s => s[ReplayTrackKind.Trace].Count));
        // What is decoded encodes to the same bytes: the recorder still writes what players have
        Assert.All(chunks.Where(c => c.Type == ReplayFile.Segment), c => Assert.Equal(c.Payload, ReplaySegment.Decode(c.Payload).Encode()));
    }

    [Fact]
    public async Task AFileThatWasCutOffIsFinishedAtTheNextStart()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        server.Recorder.Start("manual");
        for (var tick = FirstTick; tick < FirstTick + 2000; tick++)
            await TickAsync(server, tick);
        server.Recorder.Stop();
        await server.Recorder.LastWrite;
        var path = Directory.GetFiles(_directory, "*.bf2r", SearchOption.AllDirectories).Single();
        var whole = Assert.Single(store.List());

        // Without the foot, and with half of the last segment
        var bytes = File.ReadAllBytes(path);
        using (var file = File.OpenRead(path))
        {
            var last = ReplayFile.ReadChunks(file).Last(c => c.Type == ReplayFile.Segment);
            bytes = bytes[..(int)(last.Offset + 12 + last.Payload.Length / 2)];
        }

        File.WriteAllBytes(path, bytes);
        var repaired = Assert.Single(Store().List());
        Assert.Equal(whole.Id, repaired.Id);
        Assert.Equal("gunner", Assert.Single(repaired.Players).Name);
        Assert.InRange(repaired.DurationSeconds, 59, whole.DurationSeconds);
        using var again = File.OpenRead(path);
        Assert.NotNull(ReplayFile.ReadEnds(again));
    }

    [Fact]
    public async Task ANewMatchGetsItsOwnReplay()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        var tick = FirstTick;
        Round first = MakeRound(server), again = MakeRound(server), other = MakeRound(server);
        again.MatchId = first.MatchId;
        foreach (var round in new[] { first, again, other })
        {
            server.Recorder.OnRoundStart(round);
            for (var i = 0; i < 60; i++)
                await TickAsync(server, tick++);
            server.Recorder.OnRoundEnd(round);
            // The tail of the match is not over when the next round starts
            server.Recorder.OnMatchEnd();
            await TickAsync(server, tick++);
        }

        server.Recorder.OnClosed();
        await server.Recorder.LastWrite;
        Assert.Equal([(other.MatchId, 1), (first.MatchId, 2)], store.List().OrderBy(r => r.Rounds.Count).Select(r => (r.MatchId, r.Rounds.Count)));
    }

    [Fact]
    public async Task AMatchStoppedByHandStaysStopped()
    {
        var server = await WithPlayerAsync(Store());
        var tick = FirstTick;
        Round first = MakeRound(server), again = MakeRound(server), other = MakeRound(server);
        again.MatchId = first.MatchId;

        server.Recorder.OnRoundStart(first);
        await TickAsync(server, tick++);
        Assert.True(server.Recorder.Stop());
        server.Recorder.OnRoundStart(again);
        await TickAsync(server, tick++);
        Assert.Equal("idle", server.Recorder.Status.State);

        // Somebody wants it after all, then the next match records on its own
        Assert.True(server.Recorder.Start("manual"));
        await TickAsync(server, tick++);
        Assert.True(server.Recorder.Stop());
        server.Recorder.OnRoundStart(other);
        await TickAsync(server, tick++);
        Assert.Equal("recording", server.Recorder.Status.State);
        server.Recorder.OnClosed();
        await server.Recorder.LastWrite;
    }

    private static ValueTask MapAsync(GameServer server, string name) =>
        server.UpdateMapAsync(new Map { Index = 0, Name = name, GameMode = "gpm_cq", Size = 16 }, "CH", "US", DateTimeOffset.UtcNow);

    [Fact]
    public async Task AReplayIsOfOneMap()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        await MapAsync(server, "dalian_2_v_2");
        var tick = FirstTick;
        await TickAsync(server, tick++);
        Assert.True(server.Recorder.Start("manual"));
        for (var i = 0; i < 40; i++)
            await TickAsync(server, tick++);
        await MapAsync(server, "sharqi_peninsula");
        for (var i = 0; i < 40; i++)
            await TickAsync(server, tick++);
        Assert.Equal("manual", server.Recorder.Status.Trigger);
        Assert.True(server.Recorder.Stop());

        // A match ends with its map
        server.Recorder.OnRoundStart(MakeRound(server));
        await TickAsync(server, tick++);
        await TickAsync(server, tick++);
        await MapAsync(server, "dalian_2_v_2");
        await TickAsync(server, tick++);
        Assert.Equal("idle", server.Recorder.Status.State);
        await store.StopAsync(CancellationToken.None);
        await server.Recorder.LastWrite;
        Assert.Equal(["dalian_2_v_2", "sharqi_peninsula", "sharqi_peninsula"], store.List().Select(r => r.Map).Order());
    }

    [Fact]
    public async Task ADroppedRoundAndANumberThatIsNoneDoNotKeepOrEndARecording()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        var tick = FirstTick;
        server.Recorder.OnRoundStart(MakeRound(server));
        await TickAsync(server, tick++);
        await server.Applier.OnMessageAsync(null!, new EvDeath(11, tick, 3, 1, Heli, "ahe_ah1z", new Vec3(float.NaN, float.PositiveInfinity, 1)));

        // The round never ends: 29 minutes on it still records, after 30 no more
        for (; tick < FirstTick + 29 * 60 * 30; tick += 150)
            await TickAsync(server, tick);
        Assert.Equal("recording", server.Recorder.Status.State);
        for (; tick < FirstTick + 31 * 60 * 30; tick += 150)
            await TickAsync(server, tick);
        Assert.Equal("idle", server.Recorder.Status.State);
        await server.Recorder.LastWrite;
        Assert.Equal([0, 0, 1], Read().Events.Single(e => (string)e["k"]! == "death")["p"]!.AsArray().Select(v => (double)v!));
    }

    private static ReplayObject Built(int id, string template = "house_01", float x = 0) => new(id, template, new Vec3(x, 150, 200), new Vec3(90, 0, 0));

    private static string Text(JsonNode build) =>
        $"-{string.Join(',', build["removed"]!.AsArray())} +{string.Join(',', build["added"]!.AsArray().Select(o => $"{o!["id"]}@{o["p"]![0]}"))}";

    [Fact]
    public async Task ARecordingBeginsWithWhatIsBuiltAndHasEveryChange()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        var tick = FirstTick;
        server.Recorder.OnBuilt("dalian_2_v_2", [Built(1)]);
        server.Recorder.OnBuilt("dalian_2_v_2", [Built(1), Built(2, x: 12.3456f)]);
        server.Recorder.Start("manual");
        for (; tick < FirstTick + 10; tick++)
            await TickAsync(server, tick);
        // The same again (somebody was resynced), one moved, one added, all removed
        server.Recorder.OnBuilt("dalian_2_v_2", [Built(1), Built(2, x: 12.3456f)]);
        server.Recorder.OnBuilt("dalian_2_v_2", [Built(1, x: 5), Built(2, x: 12.3456f), Built(3)]);
        await TickAsync(server, tick++);
        server.Recorder.OnBuilt("dalian_2_v_2", []);
        await TickAsync(server, tick);
        server.Recorder.Stop();
        await server.Recorder.LastWrite;

        var (head, _, events, _) = Read();
        var builds = events.Where(e => (string)e["k"]! == "build").ToList();
        Assert.Equal(["- +1@0,2@12.346", "-1 +1@5,3@0", "-1,2,3 +"], builds.Select(Text));
        Assert.Equal([head.StartTick, tick - 2, tick - 1], builds.Select(b => (uint)b["t"]!));
        Assert.Equal("house_01", (string)builds[0]["added"]![0]!["template"]!);
        Assert.Equal([90, 0, 0], builds[0]["added"]![0]!["r"]!.AsArray().Select(v => (double)v!));
    }

    [Fact]
    public async Task TheSecondsBeforeAMatchHaveWhatWasBuiltThen()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        var tick = FirstTick;
        server.Recorder.OnBuilt("dalian_2_v_2", [Built(1)]);
        server.Recorder.Arm();
        for (; tick < FirstTick + 200; tick++)
            await TickAsync(server, tick);
        server.Recorder.OnBuilt("dalian_2_v_2", [Built(2)]);
        var changed = tick - 1;
        for (; tick < FirstTick + 400; tick++)
            await TickAsync(server, tick);
        server.Recorder.OnRoundStart(MakeRound(server));
        await TickAsync(server, tick++);
        await TickAsync(server, tick);
        server.Recorder.OnClosed();
        await server.Recorder.LastWrite;

        var (head, _, events, _) = Read();
        var builds = events.Where(e => (string)e["k"]! == "build").ToList();
        Assert.Equal(["- +1@0", "-1 +2@0"], builds.Select(Text));
        Assert.Equal([head.StartTick, changed], builds.Select(b => (uint)b["t"]!));
    }

    [Fact]
    public async Task ANewMapDoesNotBeginWithTheOldOnesObjects()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        await server.UpdateMapAsync(new Map { Name = "dalian_2_v_2", GameMode = "gpm_cq", Size = 16 }, "CH", "US", DateTimeOffset.UtcNow);
        await TickAsync(server, FirstTick);
        await TickAsync(server, FirstTick + 1);
        server.Recorder.OnBuilt("some_other_map", [Built(1)]);
        server.Recorder.Start("manual");
        await TickAsync(server, FirstTick + 2);
        await TickAsync(server, FirstTick + 3);
        server.Recorder.Stop();
        await server.Recorder.LastWrite;
        Assert.DoesNotContain(Read().Events, e => (string)e["k"]! == "build");
    }

    [Fact]
    public async Task ASnapshotTellsWhoReplacedWhom()
    {
        var store = Store();
        var server = await WithPlayerAsync(store);
        var tick = FirstTick;
        server.Recorder.Start("manual");
        for (var i = 0; i < 5; i++)
            await TickAsync(server, tick++);
        var other = new AdminPlayerInfo(3, "other", AdminPlayerInfo.FlagConnected, 0, "", "", new AdminPlayerScore(0, 0, 0, 0, 0, -1), Seated(tick));
        await server.Applier.OnMessageAsync(null!, new Snapshot(1, 20, tick, 30, new AdminGameState(1, 3, -1, 100, 100, 10, 0, 0, 0), [other], [], [], []));
        for (var i = 0; i < 5; i++)
            await TickAsync(server, tick++);
        server.Recorder.Stop();
        await server.Recorder.LastWrite;
        var players = Read().Foot!.Players;
        Assert.Equal(["gunner", "other"], players.Select(p => p.Name));
        Assert.True(players[0].To <= players[1].From);
    }

    [Fact]
    public async Task AFileWithOnlyAHeadGoesAndOthersStay()
    {
        Directory.CreateDirectory(_directory);
        var server = await WithPlayerAsync(Store());
        server.Recorder.Start("manual");
        await TickAsync(server, FirstTick);
        server.Recorder.Stop();
        await server.Recorder.LastWrite;
        var whole = Directory.GetFiles(_directory, "*.bf2r", SearchOption.AllDirectories).Single();
        var bytes = await File.ReadAllBytesAsync(whole);
        await File.WriteAllBytesAsync(Path.Combine(_directory, "head.bf2r"), bytes[..(8 + 12 + BitConverter.ToInt32(bytes, 12))]);
        bytes[4] = 9;
        await File.WriteAllBytesAsync(Path.Combine(_directory, "newer.bf2r"), bytes);
        await File.WriteAllTextAsync(Path.Combine(_directory, "other.bf2r"), "not a replay");

        Assert.Single(Store().List());
        Assert.Equal(["newer.bf2r", "other.bf2r", Path.GetFileName(whole)],
            Directory.GetFiles(_directory, "*.bf2r", SearchOption.AllDirectories).Select(Path.GetFileName).OrderDescending().OrderBy(n => char.IsDigit(n![0])).ThenBy(n => n));
    }

    // ---------------------------------------------------------------- watching live

    private sealed class Clock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Fact]
    public void ARunningReplayIsWatchedOnlyAsFarAsItWasThen()
    {
        var start = new DateTimeOffset(2026, 12, 27, 12, 0, 0, TimeSpan.Zero);
        var time = new Clock(start);
        var store = Store(time: time);
        var head = new ReplayHead("live", "s", "2v2", "dalian_2_v_2", "gpm_cq", start, 900, "match", Guid.NewGuid(), "US", "CH", new ReplayScale(1, 1, 1, 1, 1));
        store.Register(head);
        ReplayFoot Foot(int minute) => new(900 + (uint)minute * 1800, [],
            Enumerable.Range(1, minute).Select(n => new ReplayRound(Guid.NewGuid(), n, 1000, null, 0, [])).ToArray());
        void At(double seconds) => time.Now = start.AddSeconds(seconds);
        ReplayLive Live(int delay) => store.Live("live", TimeSpan.FromSeconds(delay))!;

        store.Update(head, new ReplayFoot(900, [], []), 100, ended: false);
        Assert.Equal((0, false), (Live(0).SizeBytes, Live(0).Ended));
        At(60);
        store.Update(head, Foot(1), 1000, ended: false);
        At(120);
        store.Update(head, Foot(2), 2000, ended: false);

        // Two minutes behind: nothing until the first minute is two minutes old
        At(179);
        Assert.Equal((0, 1), (Live(120).SizeBytes, Live(120).NextSeconds));
        At(185);
        var live = Live(120);
        Assert.Equal((1000, 2700u, 125, 55, 190, 60), (live.SizeBytes, live.EndTick, live.AgeSeconds, live.NextSeconds, live.BehindSeconds, live.DurationSeconds));
        Assert.Equal([1], live.Rounds);
        // Without a delay everything written, and the next minute is late
        Assert.Equal((2000, 1), (Live(0).SizeBytes, Live(0).NextSeconds));

        // The end is held back too
        store.Update(head, Foot(3), 3000, ended: true);
        Assert.True(Live(0).Ended);
        At(300);
        Assert.Equal((2000, false, 5), (Live(120).SizeBytes, Live(120).Ended, Live(120).NextSeconds));
        At(305);
        Assert.Equal((3000, true, 0), (Live(120).SizeBytes, Live(120).Ended, Live(120).NextSeconds));
        Assert.Null(store.Live("other", default));
    }

    [Fact]
    public void AFileFinishedByARestartIsHeldBackToo()
    {
        Directory.CreateDirectory(_directory);
        File.Copy(Path.Combine(AppContext.BaseDirectory, "Fixtures", "replay-v1.bf2r"), Path.Combine(_directory, "a.bf2r"));
        var time = new Clock(DateTimeOffset.UnixEpoch);
        var store = Store(time: time);
        var summary = Assert.Single(store.List());

        time.Now = summary.EndedAt!.Value.AddSeconds(30);
        var live = store.Live(summary.Id, TimeSpan.FromMinutes(2))!;
        Assert.Equal((0, false), (live.SizeBytes, live.Ended));
        Assert.Equal(90, live.NextSeconds, 1);
        time.Now = summary.EndedAt.Value.AddMinutes(2);
        live = store.Live(summary.Id, TimeSpan.FromMinutes(2))!;
        Assert.Equal((summary.SizeBytes, true, summary.DurationSeconds), (live.SizeBytes, live.Ended, live.DurationSeconds));
    }

    [Fact]
    public async Task ADiskThatFailsEndsTheRecordingOnly()
    {
        // A file where the folder should be
        await File.WriteAllTextAsync(_directory, "");
        try
        {
            var store = Store();
            var server = await WithPlayerAsync(store);
            var told = false;
            server.Recorder.ActiveChanged += () => told = server.Recorder.IsActive;
            server.Recorder.Start("manual");
            await TickAsync(server, FirstTick);
            await server.Recorder.LastWrite;
            await TickAsync(server, FirstTick + 1);
            Assert.Equal("idle", server.Recorder.Status.State);
            Assert.False(server.Recorder.IsActive);
            Assert.False(told);
            Assert.Empty(store.List());
        }
        finally
        {
            File.Delete(_directory);
        }
    }

    [Fact]
    public async Task AManualRecordingOutlivesTheMatchAndTheOldestReplaysGo()
    {
        var store = Store(new ReplaySettings { MaxTotalMegabytes = 1 });
        var server = await WithPlayerAsync(store);
        Assert.True(server.Recorder.Start("manual"));
        for (var tick = FirstTick; tick < FirstTick + 50; tick++)
            await TickAsync(server, tick);
        Assert.False(server.Recorder.Start("manual"));
        server.Recorder.OnMatchEnd();
        for (var tick = FirstTick + 50; tick < FirstTick + 400; tick++)
            await TickAsync(server, tick);
        Assert.Equal("recording", server.Recorder.Status.State);
        Assert.True(server.Recorder.Mark("nice"));

        // WebAdmin stops: the file is finished first
        await store.StopAsync(CancellationToken.None);
        Assert.True(server.Recorder.LastWrite.IsCompleted);
        Assert.Equal("nice", (string)Read().Events.Last()["label"]!);

        var replay = Assert.Single(store.List());
        store.Settings.MaxAgeDays = 1;
        store.ApplyLimits();
        Assert.Single(store.List());
        Assert.True(store.Delete(replay.Id));
        Assert.Empty(Directory.GetFiles(_directory, "*.bf2r", SearchOption.AllDirectories));
    }
}
