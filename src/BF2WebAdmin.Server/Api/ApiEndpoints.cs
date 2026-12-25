using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using AspNetCore.Authentication.ApiKey;
using BF2WebAdmin.Common.External;
using BF2WebAdmin.Data.Abstractions;
using BF2WebAdmin.Server.Abstractions;
using BF2WebAdmin.Server.AdminChannel;
using BF2WebAdmin.Server.Builder;
using BF2WebAdmin.Server.Controllers;
using BF2WebAdmin.Server.Entities;
using BF2WebAdmin.Server.Hubs;
using BF2WebAdmin.Server.Modules;
using BF2WebAdmin.Server.Modules.Heli2v2;
using BF2WebAdmin.Server.Replays;
using BF2WebAdmin.Server.Services;
using BF2WebAdmin.Server.Communication;
using BF2WebAdmin.Server.Communication.DTOs;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;

namespace BF2WebAdmin.Server.Api;

public record LoginRequest(string Username, string Password);
public record UserDto(string Name);
public record CommandRequest(string Command);
public record ChatRequest(string Message);
public record RconResponse(string Request, string Response);
public record ChatResponse(string? Response);
/// <summary>What a "." command said in game while it ran; empty if it said nothing.</summary>
public record CommandResponse(string Command, IReadOnlyList<string> Output);
/// <summary>The answer of a server action, for the notification.</summary>
public record ActionResponse(string Message);
public record MapRequest(string Name, string GameMode, int Size);
/// <summary>A warning or kick; without a reason a default one is used.</summary>
public record PlayerActionRequest(string? Reason);
/// <summary>A ban: Length is Perm, Round, a number of seconds, or a number with m, h, d or w (<see cref="BanLength.TryParse"/>).</summary>
public record BanRequest(string? Reason, string Length);
/// <summary>A chat command of a loaded module. Parameters are the names in the [Command] pattern; Description says what it does.</summary>
public record CommandInfoDto(IReadOnlyList<string> Aliases, IReadOnlyList<string> Parameters, int AuthLevel, IReadOnlyList<string> Modules, string? Description);
/// <summary>A ban of a CD-key hash or an IP address that need not be online. Length as in <see cref="BanRequest"/>; Name is the player's, when known.</summary>
public record AddBanRequest(string Identifier, string? Reason, string Length, string? Name);
/// <summary>
/// A player for the auth table's picker: online now on a server of the group (ServerId set), or seen on one before
/// (LastSeen: their newest join, from the join history).
/// </summary>
public record PlayerSearchDto(string Hash, string Name, string? ServerId, DateTimeOffset? LastSeen);
/// <summary>
/// What a game server needs to connect (its serverext.cfg: adminConnect PublicHost:Port, adminCertSha256 CertificatePin),
/// and WebAdmin's version and start time. PublicHost is null when not configured (ServerSettings:AdminChannel:PublicHost).
/// </summary>
public record AdminChannelInfoDto(string? PublicHost, int Port, string? CertificatePin, string Version, DateTimeOffset StartedAt);
/// <summary>A player's auth level in a server group. Name and ServerId are set while the player is on a server of the group.</summary>
public record PlayerAuthDto(string PlayerHash, int AuthLevel, string? Name, string? ServerId);
public record SetPlayerAuthRequest(string PlayerHash, int AuthLevel);

/// <summary>
/// The web API used by the web UI (src/BF2WebAdmin.Web). Live updates go through <see cref="ServerHub"/>.
/// Server ids are "ip:port" and are URL-encoded in paths.
/// </summary>
public static class ApiEndpoints
{
    public const string AdminPolicy = "Admin";

    public static void MapApi(this IEndpointRouteBuilder app)
    {
        var api = app.MapGroup("/api");

        var auth = api.MapGroup("/auth").WithTags("Auth");
        auth.MapPost("/login", LoginAsync).AllowAnonymous();
        // As a Delegate: a method that only takes an HttpContext would bind as a RequestDelegate and ignore its result
        auth.MapPost("/logout", (Delegate)LogoutAsync);
        auth.MapGet("/me", (ClaimsPrincipal user) => new UserDto(user.Identity?.Name ?? "")).RequireAuthorization(AdminPolicy);

        api.MapGet("/admin-channel", GetAdminChannel).RequireAuthorization(AdminPolicy).WithTags("WebAdmin");
        // Read by the web UI before it starts, also on the login page; holds no secrets
        api.MapGet("/config", (IOptions<StaticAssetsSettings> settings) => WebConfigDto.From(settings.Value)).AllowAnonymous().WithTags("WebAdmin");

        // For monitoring (Gatus): 200 while the game server's admin channel is connected, 503 while it is not, 404 for an unknown server
        api.MapGet("/health/servers/{serverId}", GetServerHealthAsync).AllowAnonymous().WithTags("Health");

        var servers = api.MapGroup("/servers").WithTags("Servers").RequireAuthorization(AdminPolicy);
        servers.MapGet("/", GetServersAsync);
        servers.MapPost("/", CreateServerAsync);
        servers.MapPost("/test", TestServerAsync);
        servers.MapGet("/{serverId}", GetServerAsync);
        servers.MapDelete("/{serverId}", RemoveServerAsync);
        servers.MapGet("/{serverId}/settings", GetServerSettingsAsync);
        servers.MapPut("/{serverId}/settings", UpdateServerSettingsAsync);
        servers.MapPost("/{serverId}/chat", SendChatAsync);
        servers.MapPost("/{serverId}/rcon", SendRconAsync);
        servers.MapPost("/{serverId}/commands", SendCustomCommandAsync);
        servers.MapGet("/{serverId}/commands", GetCommands);
        servers.MapGet("/{serverId}/log", (string serverId, CommandLog log) => log.Get(serverId));
        servers.MapPost("/{serverId}/map", ChangeMapAsync);
        servers.MapPost("/{serverId}/map/restart", RestartMapAsync);
        servers.MapPost("/{serverId}/map/next", NextMapAsync);
        servers.MapPost("/{serverId}/pause", TogglePauseAsync);
        servers.MapGet("/{serverId}/bans", GetBansAsync);
        servers.MapPost("/{serverId}/bans", AddBanAsync);
        servers.MapDelete("/{serverId}/bans/{identifier}", UnbanAsync);
        servers.MapPost("/{serverId}/players/{index:int}/warn", WarnPlayerAsync);
        servers.MapPost("/{serverId}/players/{index:int}/kick", KickPlayerAsync);
        servers.MapPost("/{serverId}/players/{index:int}/ban", BanPlayerAsync);
        servers.MapGet("/{serverId}/health", GetHealth);
        servers.MapGet("/{serverId}/health/connections", GetHealthConnections);
        servers.MapGet("/{serverId}/health/rounds", GetHealthRounds);
        servers.MapGet("/{serverId}/missiles", GetMissiles);
        servers.MapGet("/{serverId}/missiles/{key:int}", GetMissile);
        servers.MapBuilderEndpoints();
        servers.MapRecordingEndpoints();

        api.MapGroup("/replays").WithTags("Replays").RequireAuthorization(AdminPolicy).MapReplayEndpoints();

        // The saved layouts for other sites (BF2v2's offline editor)
        api.MapGroup("/layouts").WithTags("Layouts").RequireAuthorization(AdminPolicy).MapLayoutEndpoints();

        var modules = api.MapGroup("/").WithTags("Modules").RequireAuthorization(AdminPolicy);
        modules.MapGet("/modules", () => ModuleResolver.GetModuleInfos());
        modules.MapGet("/server-groups/{serverGroup}/modules", GetServerGroupModulesAsync);
        modules.MapPut("/server-groups/{serverGroup}/modules", SetServerGroupModulesAsync);
        modules.MapPost("/server-groups/{serverGroup}/modules/reload", ReloadServerGroupModulesAsync);

        var playerAuth = api.MapGroup("/server-groups/{serverGroup}/auth").WithTags("Player auth").RequireAuthorization(AdminPolicy);
        playerAuth.MapGet("/", GetPlayerAuthAsync);
        playerAuth.MapPut("/", SetPlayerAuthAsync);
        api.MapGet("/server-groups/{serverGroup}/players", FindPlayersAsync).WithTags("Player auth").RequireAuthorization(AdminPolicy);

        api.MapExport();
    }

    private static async Task<Results<NoContent, UnauthorizedHttpResult>> LoginAsync(LoginRequest request, HttpContext context, IOptions<AuthSettings> authSettings)
    {
        var user = authSettings.Value.Admins.FirstOrDefault(a => a.Username == request.Username);
        if (user is null || !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(user.Password), Encoding.UTF8.GetBytes(request.Password)))
            return TypedResults.Unauthorized();

        var claims = new List<Claim>
        {
            new(ClaimTypes.Name, user.Username),
            new(ClaimTypes.NameIdentifier, user.Username),
            new(ClaimTypes.Role, "Administrator"),
        };

        var identity = new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme);
        await context.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, new ClaimsPrincipal(identity),
            new AuthenticationProperties { IsPersistent = true });

        return TypedResults.NoContent();
    }

    private static async Task<NoContent> LogoutAsync(HttpContext context)
    {
        await context.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        return TypedResults.NoContent();
    }

    /// <summary>Connected servers and the configured servers that have not connected.</summary>
    private static async Task<List<ServerDto>> GetServersAsync(IGameServerRegistry registry)
    {
        var servers = registry.GetGameServers().Select(s => (ServerDto)s.ToServerUpdate()).ToList();
        servers.AddRange((await registry.GetDisconnectedServersAsync()).Select(s => s.ToServerUpdate()));
        return servers;
    }

    private static async Task<IResult> GetServerHealthAsync(string serverId, IGameServerRegistry registry)
    {
        if (registry.GetGameServer(serverId) is { SocketState: SocketState.Connected })
            return TypedResults.Text("connected");

        var known = registry.GetGameServer(serverId) is not null
                    || (await registry.GetDisconnectedServersAsync()).Any(s => s.ServerId == serverId);
        return known ? TypedResults.Text("not connected", statusCode: StatusCodes.Status503ServiceUnavailable) : TypedResults.NotFound();
    }

    private static async Task<Results<Ok<ServerSnapshotDto>, NotFound>> GetServerAsync(string serverId, IGameServerRegistry registry)
    {
        var server = registry.GetGameServer(serverId);
        if (server is not null)
            return TypedResults.Ok(server.ToSnapshot());

        var serverInfo = (await registry.GetDisconnectedServersAsync()).FirstOrDefault(s => s.ServerId == serverId);
        return serverInfo is null ? TypedResults.NotFound() : TypedResults.Ok(serverInfo.ToSnapshot());
    }

    /// <summary>
    /// How the server process runs (the module's ServerHealth windows of 10 s, rated): the latest window and the windows
    /// of the last <paramref name="minutes"/> minutes, oldest first; without it all that are kept (six hours). With them
    /// the players' connections over the latest window. Empty for a server whose module sends none. The hub's
    /// ServerHealthEvent brings each new window, and its ServerConnectionsEvent the connections.
    /// </summary>
    private static ServerHealthDto GetHealth(string serverId, ServerHealthStore health, int? minutes = null) =>
        health.Get(serverId, Since(minutes));

    /// <summary>
    /// The players' connections per window of the last <paramref name="minutes"/> minutes, oldest first; without it all
    /// that are kept (six hours). A window's connections have its tick.
    /// </summary>
    private static IReadOnlyList<ServerConnectionsDto> GetHealthConnections(string serverId, ServerHealthStore health, int? minutes = null) =>
        health.GetConnections(serverId, Since(minutes));

    /// <summary>
    /// The server's 2v2 rounds (Heli2v2) that went on in the last <paramref name="minutes"/> minutes, in start order;
    /// without it all that are kept (six hours, like the health windows). Kept in memory: none from before WebAdmin
    /// started, and none for a server without the Heli2v2 module or one that is not connected.
    /// </summary>
    private static IReadOnlyList<HealthRoundDto> GetHealthRounds(string serverId, IGameServerRegistry registry, int? minutes = null)
    {
        var heli2v2 = (registry.GetGameServer(serverId) as GameServer)?.ModManager?.GetModule<Heli2v2Module>();
        if (heli2v2 == null)
            return [];

        return heli2v2.GetRounds(Since(minutes)?.UtcDateTime)
            .Select(r => new HealthRoundDto(r.MatchId, r.RoundId, r.Number, Utc(r.Start), r.End is { } end ? Utc(end) : null))
            .ToArray();

        static DateTimeOffset Utc(DateTime time) => new(DateTime.SpecifyKind(time, DateTimeKind.Utc));
    }

    private static DateTimeOffset? Since(int? minutes) => minutes is { } m ? DateTimeOffset.UtcNow.AddMinutes(-Math.Max(m, 0)) : null;

    /// <summary>The last traced TV missiles of a connected server, newest first (the 3D viewer's list).</summary>
    private static Results<Ok<IReadOnlyList<MissileSummaryDto>>, NotFound> GetMissiles(string serverId, IGameServerRegistry registry) =>
        registry.GetGameServer(serverId) is GameServer server ? TypedResults.Ok(server.Viewer.Missiles) : TypedResults.NotFound();

    /// <summary>A traced missile's whole flight: per tick the missile and every target where it is and where it was tested.</summary>
    private static Results<Ok<MissileReplayDto>, NotFound> GetMissile(string serverId, int key, IGameServerRegistry registry) =>
        registry.GetGameServer(serverId) is GameServer server && server.Viewer.GetMissile(key) is { } missile
            ? TypedResults.Ok(missile)
            : TypedResults.NotFound();

    private static async Task<ServerDataDto> GetServerSettingsAsync(string serverId, IServerSettingsRepository repository, IGameServerRegistry registry)
    {
        var server = await repository.GetServerAsync(serverId);
        if (server is not null)
            return server.ToDto();

        // A server from ServerSettings:GameServers (such as the AppHost's openbf2) has no row. Saving the form adds one,
        // which then wins over the configured entry
        var serverInfo = await registry.FindServerInfoAsync(serverId);
        if (serverInfo is null)
            return new ServerDataDto { ServerId = serverId, ServerGroup = "default" };

        return new ServerDataDto
        {
            ServerId = serverInfo.ServerId,
            ServerGroup = serverInfo.ServerGroup,
            IpAddress = serverInfo.IpAddress,
            GamePort = serverInfo.GamePort,
            QueryPort = serverInfo.QueryPort,
            DiscordBotToken = serverInfo.DiscordBot?.Token ?? "",
            DiscordAdminChannel = serverInfo.DiscordBot?.AdminChannel ?? "",
            DiscordNotificationChannel = serverInfo.DiscordBot?.NotificationChannel ?? "",
            DiscordMatchResultChannel = serverInfo.DiscordBot?.MatchResultChannel ?? "",
            AdminKey = serverInfo.AdminKey,
            IsTestServer = serverInfo.IsTestServer
        };
    }

    private static async Task<NoContent> CreateServerAsync(ServerDataDto server, IGameServerRegistry registry, IHubContext<ServerHub, IServerHubClient> hub)
    {
        await registry.AddOrUpdateServerAsync(server.ToEntity());
        await BroadcastServerAsync(server.ServerId, registry, hub);
        return TypedResults.NoContent();
    }

    private static async Task<Results<NoContent, BadRequest<string>>> UpdateServerSettingsAsync(string serverId, ServerDataDto server, IGameServerRegistry registry,
        IHubContext<ServerHub, IServerHubClient> hub)
    {
        if (server.ServerId != serverId)
            return TypedResults.BadRequest("The server id in the path and the body differ");

        await registry.AddOrUpdateServerAsync(server.ToEntity());
        await BroadcastServerAsync(serverId, registry, hub);
        return TypedResults.NoContent();
    }

    private static async Task<NoContent> RemoveServerAsync(string serverId, IGameServerRegistry registry, IHubContext<ServerHub, IServerHubClient> hub)
    {
        await registry.RemoveServerAsync(serverId);
        await hub.Clients.All.ServerRemoveEvent(new Communication.Events.ServerRemoveEvent { ServerId = serverId });
        return TypedResults.NoContent();
    }

    private static async Task BroadcastServerAsync(string serverId, IGameServerRegistry registry, IHubContext<ServerHub, IServerHubClient> hub)
    {
        var server = registry.GetGameServer(serverId)?.ToServerUpdate()
                     ?? (await registry.GetDisconnectedServersAsync()).FirstOrDefault(s => s.ServerId == serverId)?.ToServerUpdate();

        if (server is not null)
            await hub.Clients.All.ServerUpdateEvent(server);
    }

    /// <summary>Whether the server's admin channel is connected (the server dials WebAdmin; it needs a saved row with its admin key) and whether its GameSpy query answers.</summary>
    private static async Task<TestServerResult[]> TestServerAsync(ServerDataDto server, IGameServerRegistry registry)
    {
        TestServerResult channel;
        TestServerResult gamespy;

        var serverId = string.IsNullOrWhiteSpace(server.ServerId) ? $"{server.IpAddress}:{server.GamePort}" : server.ServerId;
        channel = registry.GetGameServer(serverId) is { SocketState: SocketState.Connected }
            ? new TestServerResult("Admin channel", true, "Connected")
            : new TestServerResult("Admin channel", false,
                $"{serverId} is not connected. The server connects by itself once it is saved here with the admin key of its serverext.cfg");

        try
        {
            var gamespyResponse = await new Gamespy3Service().QueryServerAsync(IPAddress.Parse(server.IpAddress), server.QueryPort);
            gamespy = string.IsNullOrWhiteSpace(gamespyResponse.Name)
                ? new TestServerResult("Gamespy query", false, $"No server name from {server.IpAddress}:{server.QueryPort}")
                : new TestServerResult("Gamespy query", true, gamespyResponse.Name);
        }
        catch (Exception e)
        {
            gamespy = new TestServerResult("Gamespy query", false, e.Message);
        }

        return [channel, gamespy];
    }

    private static async Task<Results<Ok<ChatResponse>, NotFound>> SendChatAsync(string serverId, ChatRequest request, ClaimsPrincipal user, IGameServerRegistry registry,
        CommandLog log)
    {
        if (GetWebModule(registry, serverId) is not { } module)
            return TypedResults.NotFound();

        Activity.Current?.SetTag("bf2wa.server-id", serverId);
        Activity.Current?.SetTag("bf2wa.custom-command", request.Message);
        var response = await module.HandleAdminChatAsync(GetUserId(user), request.Message);
        var kind = request.Message.StartsWith('.') ? CommandKind.Command : request.Message.StartsWith('!') ? CommandKind.Rcon : CommandKind.Chat;
        await log.AddAsync(serverId, GetUserId(user), kind, request.Message, response, true);
        return TypedResults.Ok(new ChatResponse(response));
    }

    private static async Task<Results<Ok<RconResponse>, NotFound>> SendRconAsync(string serverId, CommandRequest request, ClaimsPrincipal user,
        IGameServerRegistry registry, CommandLog log)
    {
        if (GetWebModule(registry, serverId) is not { } module)
            return TypedResults.NotFound();

        Activity.Current?.SetTag("bf2wa.server-id", serverId);
        Activity.Current?.SetTag("bf2wa.custom-command", request.Command);
        var response = await module.HandleRconCommandAsync(GetUserId(user), request.Command);
        await log.AddAsync(serverId, GetUserId(user), CommandKind.Rcon, request.Command, response, true);
        return TypedResults.Ok(new RconResponse(request.Command, response));
    }

    private static async Task<Results<Ok<CommandResponse>, NotFound>> SendCustomCommandAsync(string serverId, CommandRequest request, ClaimsPrincipal user,
        IGameServerRegistry registry, CommandLog log)
    {
        if (GetWebModule(registry, serverId) is not { } module)
            return TypedResults.NotFound();

        Activity.Current?.SetTag("bf2wa.server-id", serverId);
        Activity.Current?.SetTag("bf2wa.custom-command", request.Command);
        var output = await module.HandleCustomCommandAsync(GetUserId(user), request.Command);
        await log.AddAsync(serverId, GetUserId(user), CommandKind.Command, request.Command, output.Count > 0 ? string.Join('\n', output) : null, true);
        return TypedResults.Ok(new CommandResponse(request.Command, output));
    }

    /// <summary>The chat commands of the server's loaded modules, for the command panel and the chat box's completion.</summary>
    private static Results<Ok<CommandInfoDto[]>, NotFound> GetCommands(string serverId, IGameServerRegistry registry)
    {
        if (registry.GetGameServer(serverId) is not { } server)
            return TypedResults.NotFound();

        return TypedResults.Ok(server.ModManager.GetCommands()
            .Select(c => new CommandInfoDto(c.Aliases, c.Parameters, (int)c.AuthLevel, c.Modules, c.Description))
            .ToArray());
    }

    /// <summary>Run a map of the rotation now (the admin channel's typed Map command, by name, mode and size).</summary>
    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> ChangeMapAsync(string serverId, MapRequest request, ClaimsPrincipal user,
        IGameServerRegistry registry, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, $"Change map to {request.Name} ({request.GameMode}, {request.Size})", async server =>
        {
            await server.GameWriter.RunMapAsync(request.Name, request.GameMode, request.Size);
            return $"Loading {request.Name}";
        });

    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> RestartMapAsync(string serverId, ClaimsPrincipal user,
        IGameServerRegistry registry, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, "Restart map", async server =>
        {
            await server.GameWriter.RestartMapAsync();
            return "Restarting the round";
        });

    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> NextMapAsync(string serverId, ClaimsPrincipal user,
        IGameServerRegistry registry, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, "Run next map", async server =>
        {
            await server.GameWriter.RunNextMapAsync();
            return "Loading the next map";
        });

    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> TogglePauseAsync(string serverId, ClaimsPrincipal user,
        IGameServerRegistry registry, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, "Toggle pause", async server =>
        {
            var output = await server.GameWriter.ConsoleAsync("gameLogic.togglePause");
            return output.Count > 0 ? string.Join('\n', output) : "Pause toggled";
        });

    /// <summary>Runs a typed admin channel command. A refusal or a closed link is a 400 with the reason, which the web UI shows.</summary>
    private static async Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> RunActionAsync(string serverId, ClaimsPrincipal user,
        IGameServerRegistry registry, CommandLog log, string description, Func<IGameServer, Task<string>> action)
    {
        if (registry.GetGameServer(serverId) is not { } server)
            return TypedResults.NotFound();

        Activity.Current?.SetTag("bf2wa.server-id", serverId);
        Activity.Current?.SetTag("bf2wa.custom-command", description);
        try
        {
            var message = await action(server);
            await log.AddAsync(serverId, GetUserId(user), CommandKind.Action, description, message, true);
            return TypedResults.Ok(new ActionResponse(message));
        }
        catch (AdminCommandException e)
        {
            var message = ServerAdmin.Describe(e);
            await log.AddAsync(serverId, GetUserId(user), CommandKind.Action, description, message, false);
            return TypedResults.BadRequest(message);
        }
    }

    /// <summary>The server's ban list (the engine's, read over the admin channel) with who banned and why, newest first.</summary>
    private static async Task<Results<Ok<IReadOnlyList<BanDto>>, BadRequest<string>, NotFound>> GetBansAsync(string serverId, IGameServerRegistry registry,
        IServerBanRepository bans)
    {
        if (registry.GetGameServer(serverId) is not { } server)
            return TypedResults.NotFound();

        try
        {
            return TypedResults.Ok(await new ServerAdmin(server, bans).GetBansAsync());
        }
        catch (AdminCommandException e)
        {
            return TypedResults.BadRequest(ServerAdmin.Describe(e));
        }
    }

    /// <summary>Ban a CD-key hash or an IP address, online or not (a player online with it is banned and kicked).</summary>
    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> AddBanAsync(string serverId, AddBanRequest request, ClaimsPrincipal user,
        IGameServerRegistry registry, IServerBanRepository bans, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, $"Ban {request.Name ?? request.Identifier} ({request.Length}): {request.Reason}", server =>
        {
            if (!BanLength.TryParse(request.Length, out var length))
                throw new AdminCommandException($"Not a ban length: '{request.Length}' (Perm, Round, seconds, or 30m, 12h, 7d, 2w)", AdminErrorCode.InvalidValue);

            return new ServerAdmin(server, bans).BanAsync(request.Identifier ?? "", length, request.Reason, GetUserId(user), request.Name);
        });

    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> UnbanAsync(string serverId, string identifier, ClaimsPrincipal user,
        IGameServerRegistry registry, IServerBanRepository bans, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, $"Unban {identifier}", server => new ServerAdmin(server, bans).UnbanAsync(identifier));

    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> WarnPlayerAsync(string serverId, int index, PlayerActionRequest request,
        ClaimsPrincipal user, IGameServerRegistry registry, IServerBanRepository bans, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, $"Warn {PlayerName(registry, serverId, index)}: {request.Reason}", server =>
        {
            var admin = new ServerAdmin(server, bans);
            return Task.FromResult(admin.Warn(admin.GetPlayer(index), request.Reason, GetUserId(user)));
        });

    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> KickPlayerAsync(string serverId, int index, PlayerActionRequest request,
        ClaimsPrincipal user, IGameServerRegistry registry, IServerBanRepository bans, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, $"Kick {PlayerName(registry, serverId, index)}: {request.Reason}", server =>
        {
            var admin = new ServerAdmin(server, bans);
            return admin.KickAsync(admin.GetPlayer(index), request.Reason, GetUserId(user));
        });

    private static Task<Results<Ok<ActionResponse>, BadRequest<string>, NotFound>> BanPlayerAsync(string serverId, int index, BanRequest request,
        ClaimsPrincipal user, IGameServerRegistry registry, IServerBanRepository bans, CommandLog log) =>
        RunActionAsync(serverId, user, registry, log, $"Ban {PlayerName(registry, serverId, index)} ({request.Length}): {request.Reason}", server =>
        {
            if (!BanLength.TryParse(request.Length, out var length))
                throw new AdminCommandException($"Not a ban length: '{request.Length}' (Perm, Round, seconds, or 30m, 12h, 7d, 2w)", AdminErrorCode.InvalidValue);

            var admin = new ServerAdmin(server, bans);
            return admin.BanAsync(admin.GetPlayer(index), length, request.Reason, GetUserId(user));
        });

    private static string PlayerName(IGameServerRegistry registry, string serverId, int index) =>
        registry.GetGameServer(serverId)?.Players.FirstOrDefault(p => p.Index == index)?.DisplayName ?? $"player {index}";

    private static async Task<string[]> GetServerGroupModulesAsync(string serverGroup, IServerSettingsRepository repository)
    {
        var modules = await repository.GetModulesAsync(serverGroup);
        return modules.Concat(ModManager.DefaultModuleNames).Distinct().Order().ToArray();
    }

    private static async Task<Results<NoContent, BadRequest<string>>> SetServerGroupModulesAsync(string serverGroup, string[] moduleNames, IServerSettingsRepository repository)
    {
        if (serverGroup == "default")
            return TypedResults.BadRequest("The default server group cannot be changed");

        await repository.SetModulesAsync(serverGroup, moduleNames);
        return TypedResults.NoContent();
    }

    private static async Task<NoContent> ReloadServerGroupModulesAsync(string serverGroup, IGameServerRegistry registry)
    {
        foreach (var gameServer in registry.GetGameServers(serverGroup))
        {
            // TODO: disable whatever the old modmanager is doing, dispose and finish all long-running tasks
            await gameServer.CreateModManagerAsync(true);
        }

        return TypedResults.NoContent();
    }

    /// <summary>The players with an auth level other than the default (All) in the group, highest first.</summary>
    private static async Task<PlayerAuthDto[]> GetPlayerAuthAsync(string serverGroup, IServerSettingsRepository repository, IGameServerRegistry registry)
    {
        var online = OnlinePlayers(serverGroup, registry);
        return (await repository.GetPlayerAuthAsync(serverGroup))
            .Where(a => a.AuthLevel != (int)Common.Auth.All)
            .Select(a => online.TryGetValue(a.PlayerHash, out var p)
                ? new PlayerAuthDto(a.PlayerHash, a.AuthLevel, p.Name, p.ServerId)
                : new PlayerAuthDto(a.PlayerHash, a.AuthLevel, NameFromKey(a.PlayerHash), null))
            .OrderByDescending(a => a.AuthLevel)
            .ThenBy(a => a.Name ?? a.PlayerHash, StringComparer.OrdinalIgnoreCase)
            .ToArray();
    }

    private static readonly int[] AuthLevels = Enum.GetValues<Common.Auth>().Where(a => a != Common.Auth.None).Select(a => (int)a).ToArray();

    // ServerPlayerAuth.PlayerHash is nvarchar(50)
    private const int MaxPlayerHashLength = 50;

    /// <summary>
    /// Set a player's auth level in the group, by CD-key hash (or the "name:" key of a test server). The default level,
    /// All (10), is how an entry is removed: the row stays, with the level a player without a row has. The group's
    /// servers read the new levels at once.
    /// </summary>
    private static async Task<Results<NoContent, BadRequest<string>>> SetPlayerAuthAsync(string serverGroup, SetPlayerAuthRequest request, ClaimsPrincipal user,
        IServerSettingsRepository repository, IGameServerRegistry registry, CommandLog log)
    {
        var hash = request.PlayerHash?.Trim() ?? "";
        if (hash.Length == 0 || hash.Length > MaxPlayerHashLength)
            return TypedResults.BadRequest($"The player hash must be 1-{MaxPlayerHashLength} characters");
        if (!AuthLevels.Contains(request.AuthLevel))
            return TypedResults.BadRequest($"Unknown auth level {request.AuthLevel}");
        if (hash == WebModule.WebAdminHashGod || hash.StartsWith("DiscordBotHash", StringComparison.Ordinal))
            return TypedResults.BadRequest("That hash belongs to WebAdmin itself");

        await repository.SetPlayerAuthAsync(serverGroup, hash, request.AuthLevel);

        var name = OnlinePlayers(serverGroup, registry).TryGetValue(hash, out var p) ? p.Name : NameFromKey(hash) ?? hash;
        foreach (var server in registry.GetGameServers(serverGroup))
        {
            await server.ModManager.GetAuthPlayersAsync();
            await log.AddAsync(server.Id, GetUserId(user), CommandKind.Action,
                $"Set the auth level of {name} to {(Common.Auth)request.AuthLevel} ({request.AuthLevel})", null, true);
        }

        return TypedResults.NoContent();
    }

    private const int MaxPlayerResults = 20;

    /// <summary>
    /// The players whose name contains <paramref name="query"/> (ignoring case) or whose hash starts with it: those online
    /// on the group's servers first, then those seen on them before (the join history, by the servers' addresses), newest
    /// first; at most 20, one per hash. Players without a hash are left out.
    /// </summary>
    private static async Task<PlayerSearchDto[]> FindPlayersAsync(string serverGroup, IGameServerRegistry registry, IJoinHistoryRepository joins,
        string query = "")
    {
        query = query.Trim();
        if (query.Length < 2)
            return [];

        var results = new Dictionary<string, PlayerSearchDto>(StringComparer.OrdinalIgnoreCase);
        foreach (var (hash, (name, serverId)) in OnlinePlayers(serverGroup, registry))
        {
            if (name.Contains(query, StringComparison.OrdinalIgnoreCase) || hash.StartsWith(query, StringComparison.OrdinalIgnoreCase))
                results.TryAdd(hash, new PlayerSearchDto(hash, name, serverId, null));
        }

        var addresses = registry.GetGameServers(serverGroup).Select(s => s.IpAddress.ToString())
            .Concat((await registry.GetDisconnectedServersAsync()).Where(s => s.ServerGroup == serverGroup).Select(s => s.IpAddress))
            .Where(ip => !string.IsNullOrEmpty(ip))
            .ToArray();

        foreach (var join in await joins.FindJoinsAsync(addresses, query, 500))
        {
            if (results.Count >= MaxPlayerResults)
                break;
            if (results.TryGetValue(join.Guid, out var online))
            {
                if (online.LastSeen is null)
                    results[join.Guid] = online with { LastSeen = new DateTimeOffset(DateTime.SpecifyKind(join.JoinDate, DateTimeKind.Utc)) };
                continue;
            }

            results[join.Guid] = new PlayerSearchDto(join.Guid, join.Name, null, new DateTimeOffset(DateTime.SpecifyKind(join.JoinDate, DateTimeKind.Utc)));
        }

        return results.Values.Take(MaxPlayerResults).ToArray();
    }

    private static readonly DateTimeOffset StartedAt = new(Process.GetCurrentProcess().StartTime.ToUniversalTime(), TimeSpan.Zero);

    private static readonly string Version =
        typeof(ApiEndpoints).Assembly.GetCustomAttribute<System.Reflection.AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "";

    /// <summary>What a game server's serverext.cfg needs to connect to this WebAdmin, and its version.</summary>
    private static AdminChannelInfoDto GetAdminChannel(IOptions<ServerSettings> settings, AdminListener listener)
    {
        var channel = settings.Value.AdminChannel;
        return new AdminChannelInfoDto(string.IsNullOrWhiteSpace(channel.PublicHost) ? null : channel.PublicHost.Trim(), channel.Port,
            listener.CertificatePin, Version, StartedAt);
    }

    private static Dictionary<string, (string Name, string ServerId)> OnlinePlayers(string serverGroup, IGameServerRegistry registry)
    {
        var players = new Dictionary<string, (string Name, string ServerId)>();
        foreach (var server in registry.GetGameServers(serverGroup))
        foreach (var player in server.Players.Where(p => !string.IsNullOrEmpty(p.Hash)))
            players.TryAdd(player.Hash, (player.Name, server.Id));
        return players;
    }

    /// <summary>A test server keys players without a CD-key hash by name ("name:" + name).</summary>
    private static string? NameFromKey(string playerHash) => playerHash.StartsWith("name:", StringComparison.Ordinal) ? playerHash[5..] : null;

    private static WebModule? GetWebModule(IGameServerRegistry registry, string serverId) =>
        registry.GetGameServer(serverId)?.ModManager.GetModule<WebModule>();

    private static string GetUserId(ClaimsPrincipal user) => user.FindFirstValue(ClaimTypes.NameIdentifier) ?? "";
}
