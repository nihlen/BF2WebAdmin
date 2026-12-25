using BF2WebAdmin.Common;
using BF2WebAdmin.Server.Abstractions;
using BF2WebAdmin.Server.Extensions;

namespace BF2WebAdmin.Server.Commands.BF2;

[Command("demo", Auth.All, Description = "Says whether the game is being recorded for the replay viewer.")]
public class DemoStatusCommand : BaseCommand
{
}

[Command("demo <Action>", Auth.Admin, Description = "Records the game for the replay viewer: start, stop, or mark to set a bookmark in the running recording.")]
public class DemoCommand : BaseCommand
{
    public string Action { get; set; }
}
