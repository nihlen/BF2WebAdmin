using BF2WebAdmin.Common;
using BF2WebAdmin.Common.Entities.Game;
using BF2WebAdmin.Server.Abstractions;
using BF2WebAdmin.Server.Commands.BF2;
using BF2WebAdmin.Server.Constants;
using BF2WebAdmin.Server.Modules.Heli2v2;
using MessageType = BF2WebAdmin.Common.Entities.Game.MessageType;

namespace BF2WebAdmin.Server.Modules;

/// <summary>
/// Tells the server's replay recorder (<see cref="Replays.ReplayRecorder"/>, docs/replays.md) about the 2v2 matches, so
/// that it records them on its own, and has the .demo commands. Loaded on every server with <see cref="BF2Module"/>.
/// </summary>
[LoadedWith(typeof(BF2Module))]
[ModuleInfo("Demo", "Records matches for the replay viewer, on its own or with .demo start and .demo stop.")]
public class DemoModule : BaseModule,
    IHandleEventAsync<ChatMessageEvent>,
    IHandleEventAsync<RoundStartEvent>,
    IHandleEventAsync<RoundEndEvent>,
    IHandleEventAsync<MatchEndEvent>,
    IHandleCommand<DemoStatusCommand>,
    IHandleCommand<DemoCommand>
{
    public DemoModule(IGameServer server, ILogger<DemoModule> logger, CancellationTokenSource cts) : base(server, logger, cts)
    {
    }

    /// <summary>A crew that says ready may start a round any moment: the recorder collects from now on.</summary>
    public ValueTask HandleAsync(ChatMessageEvent e)
    {
        if (e.Message is { Type: MessageType.Player, Channel: ChatChannel.Global, Player.Vehicle.Players.Count: >= 2 } && GameServer.Recorder.AutoRecord &&
            GameServer.ModManager?.GetModule<Heli2v2Module>() is { RoundsActive: true } && ReadyMessage.Parse(e.Message.Text) == ReadyChat.Ready)
            GameServer.Recorder.Arm();
        return ValueTask.CompletedTask;
    }

    public ValueTask HandleAsync(RoundStartEvent e)
    {
        GameServer.Recorder.OnRoundStart(e.Round);
        return ValueTask.CompletedTask;
    }

    public ValueTask HandleAsync(RoundEndEvent e)
    {
        GameServer.Recorder.OnRoundEnd(e.Round);
        return ValueTask.CompletedTask;
    }

    public ValueTask HandleAsync(MatchEndEvent e)
    {
        GameServer.Recorder.OnMatchEnd();
        return ValueTask.CompletedTask;
    }

    public void Handle(DemoStatusCommand command) =>
        GameServer.GameWriter.SendText(GameServer.Recorder.Status.State == "recording" ? "The game is being recorded" : "The game is not being recorded");

    public void Handle(DemoCommand command)
    {
        var recorder = GameServer.Recorder;
        GameServer.GameWriter.SendText(command.Action.ToLowerInvariant() switch
        {
            "start" => recorder.Start("manual") ? "Recording started" : "Already recording",
            "stop" => recorder.Stop() ? "Recording stopped" : "Not recording",
            "mark" => recorder.Mark(command.Message.Player?.Name ?? "Mark") ? "Bookmark set" : "Not recording",
            _ => "Use .demo start, .demo stop or .demo mark",
        });
    }
}
