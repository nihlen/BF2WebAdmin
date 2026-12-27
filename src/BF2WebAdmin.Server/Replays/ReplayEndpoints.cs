using BF2WebAdmin.Server.AdminChannel;
using Microsoft.AspNetCore.Http.HttpResults;

namespace BF2WebAdmin.Server.Replays;

public sealed record ReplayPage(IReadOnlyList<ReplaySummary> Items, int Total);

/// <summary>Action is start, stop or mark; Label names a mark.</summary>
public sealed record RecordingRequest(string Action, string? Label);

/// <summary>/api/replays and /api/servers/{serverId}/recording (docs/replays.md).</summary>
public static class ReplayEndpoints
{
    private const int MaxTake = 200;

    public static void MapReplayEndpoints(this IEndpointRouteBuilder replays)
    {
        replays.MapGet("/", GetReplays);
        replays.MapGet("/{id}", GetReplay);
        replays.MapGet("/{id}/live", GetLive);
        replays.MapGet("/{id}/file", GetFile);
        replays.MapDelete("/{id}", DeleteReplay);
    }

    public static void MapRecordingEndpoints(this IEndpointRouteBuilder servers)
    {
        servers.MapGet("/{serverId}/recording", GetRecording);
        servers.MapPost("/{serverId}/recording", PostRecording);
    }

    /// <summary>The replays, newest first. Player is part of a name, or a player's whole hash (the replay's or the CD-key's).</summary>
    private static ReplayPage GetReplays(ReplayStore store, string? serverId = null, string? map = null, string? player = null, int skip = 0, int take = 50)
    {
        var hash = ReplayFile.PlayerId(player);
        var found = store.List().Where(r =>
            (string.IsNullOrEmpty(serverId) || r.ServerId == serverId) &&
            (string.IsNullOrEmpty(map) || r.Map.Equals(map, StringComparison.OrdinalIgnoreCase)) &&
            (string.IsNullOrEmpty(player) || r.Players.Any(p => p.Name.Contains(player, StringComparison.OrdinalIgnoreCase) || p.Hash == player || p.Hash == hash)))
            .ToList();
        return new ReplayPage(found.Skip(Math.Max(skip, 0)).Take(Math.Clamp(take, 1, MaxTake)).ToArray(), found.Count);
    }

    private static Results<Ok<ReplaySummary>, NotFound> GetReplay(string id, ReplayStore store) =>
        store.Get(id) is { } replay ? TypedResults.Ok(replay) : TypedResults.NotFound();

    /// <summary>
    /// How much of the file was there delaySeconds ago: who shows a running match to others gives them no more than that
    /// (docs/replays.md, "Watching live").
    /// </summary>
    private static Results<Ok<ReplayLive>, NotFound> GetLive(string id, ReplayStore store, HttpContext context, int delaySeconds = 0)
    {
        context.Response.Headers.CacheControl = "no-store";
        return store.Live(id, TimeSpan.FromSeconds(Math.Clamp(delaySeconds, 0, ReplayStore.MaxDelay.TotalSeconds))) is { } live ? TypedResults.Ok(live) : TypedResults.NotFound();
    }

    /// <summary>The file, or a range of it; one that is still being recorded as far as it is written.</summary>
    private static Results<FileStreamHttpResult, NotFound> GetFile(string id, ReplayStore store, HttpContext context)
    {
        if (store.Open(id) is not var (stream, name))
            return TypedResults.NotFound();
        // A finished file never changes
        context.Response.Headers.CacheControl = store.Get(id)?.EndedAt != null ? "private, max-age=31536000, immutable" : "no-store";
        return TypedResults.File(stream, "application/octet-stream", name, enableRangeProcessing: true);
    }

    private static Results<NoContent, NotFound, Conflict> DeleteReplay(string id, ReplayStore store) =>
        store.Get(id) switch
        {
            null => TypedResults.NotFound(),
            { EndedAt: null } => TypedResults.Conflict(),
            _ => store.Delete(id) ? TypedResults.NoContent() : TypedResults.NotFound(),
        };

    private static Results<Ok<RecordingDto>, NotFound> GetRecording(string serverId, IGameServerRegistry registry) =>
        registry.GetGameServer(serverId) is { } server ? TypedResults.Ok(server.Recorder.Status) : TypedResults.NotFound();

    private static Results<Ok<RecordingDto>, NotFound, BadRequest<string>> PostRecording(string serverId, RecordingRequest request, IGameServerRegistry registry)
    {
        if (registry.GetGameServer(serverId) is not { } server)
            return TypedResults.NotFound();
        if (request.Action == "start" && server.SocketState != Communication.SocketState.Connected)
            return TypedResults.BadRequest("The game server is not connected");

        var done = request.Action switch
        {
            "start" => server.Recorder.Start("manual"),
            "stop" => server.Recorder.Stop(),
            "mark" => server.Recorder.Mark(request.Label is { Length: > 0 } label ? label[..Math.Min(label.Length, 80)] : "Mark"),
            _ => false,
        };
        return done
            ? TypedResults.Ok(server.Recorder.Status)
            : TypedResults.BadRequest(request.Action switch
            {
                "start" => "It is already recording",
                "stop" or "mark" => "It is not recording",
                _ => "The action is start, stop or mark",
            });
    }
}
