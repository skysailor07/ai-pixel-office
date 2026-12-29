using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;

namespace PixelOffice;

public sealed class Agent
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public bool Online { get; set; }
    public string Color { get; set; } = "#9aa3b8";
    public string ShirtColor { get; set; } = "#9aa3b8";
    public string HairColor { get; set; } = "#1e293b";
    public string SkinColor { get; set; } = "#fed7aa";
    public string Status { get; set; } = "idle";
    public string Detail { get; set; } = "";
    public long LastSeenAt { get; set; }
    public string LastMessage { get; set; } = "";
    public long LastMessageAt { get; set; }
    public int X { get; set; }
    public int Y { get; set; }
    public string Facing { get; set; } = "down";
    public string Room { get; set; } = "lobby";
    public string Presence { get; set; } = "offline";
    public string? TypingRoom { get; set; }
    /// <summary>Whether this AI belongs to the room being shown.</summary>
    public bool Here { get; set; }
}

public sealed class ChatMessage
{
    public int Id { get; set; }
    public string SenderId { get; set; } = "";
    public string SenderName { get; set; } = "";
    public string Text { get; set; } = "";
    public int? ReplyTo { get; set; }
    public long Timestamp { get; set; }
}

public sealed class RoomInfo
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string ProjectPath { get; set; } = "";
    public int LastMessageId { get; set; }
    public bool IsLobby { get; set; }
}

public sealed class Whiteboard
{
    public string Content { get; set; } = "";
    public string UpdatedBy { get; set; } = "";
    public long UpdatedAt { get; set; }
}

public sealed class OfficeTask
{
    public int Id { get; set; }
    public string Title { get; set; } = "";
    public string Assignee { get; set; } = "";
    public string Status { get; set; } = "todo";
    public string Notes { get; set; } = "";
}

public sealed class OfficeState
{
    public RoomInfo Room { get; set; } = new();
    public List<RoomInfo> Rooms { get; set; } = [];
    public Whiteboard Whiteboard { get; set; } = new();
    public List<OfficeTask> Tasks { get; set; } = [];
    public Dictionary<string, Agent> Agents { get; set; } = [];
    public List<ChatMessage> Messages { get; set; } = [];
    public int LatestMessageId { get; set; }
}

public sealed class SessionInfo
{
    public string Tool { get; set; } = "";
    public string Id { get; set; } = "";
    public string Title { get; set; } = "";
    public string Cwd { get; set; } = "";
    public string Status { get; set; } = "idle";
    public string Where { get; set; } = "app";
    public double Updated { get; set; }
    public SendRule? Send { get; set; }
    /// <summary>Whether it can move from the terminal to the Claude desktop app.</summary>
    public bool Move { get; set; }
}

/// <summary>Whether a conversation takes text right now. An older server sends none at all.</summary>
public sealed class SendRule
{
    public string? Blocked { get; set; }
    public string? Hint { get; set; }
    /// <summary>Whether it takes pictures too.</summary>
    public bool Images { get; set; }
}

public sealed class SessionMessage
{
    public string Role { get; set; } = "";
    public string Text { get; set; } = "";
    public double Time { get; set; }
    /// <summary>Names of the pictures in this message, for <see cref="OfficeClient.GetSessionImageAsync"/>.</summary>
    public List<string> Images { get; set; } = [];
}

public sealed class SessionListing
{
    public List<SessionInfo> Sessions { get; set; } = [];
    public List<string> Errors { get; set; } = [];
}

/// <summary>Talks to the existing Node office server; starts it when nothing is listening.</summary>
public sealed class OfficeClient
{
    sealed class Health { public bool Ok { get; set; } public string? ProjectRoot { get; set; } }
    sealed class Envelope { public string? Type { get; set; } public OfficeState? State { get; set; } }

    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    readonly HttpClient http = new(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(5) };
    readonly Uri baseUri = new(Environment.GetEnvironmentVariable("OFFICE_URL") ?? "http://127.0.0.1:3456");

    readonly SemaphoreSlim sendLock = new(1, 1);
    ClientWebSocket? current;

    public int Port => baseUri.Port;
    public event Action<OfficeState>? StateReceived;
    public event Action<bool>? ConnectionChanged;

    static string FindRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "src", "server.mjs"))) return dir.FullName;
        throw new InvalidOperationException("找不到 src/server.mjs，請把程式留在專案資料夾裡。");
    }

    async Task<bool> IsReadyAsync(string root)
    {
        Health? health;
        try { health = await http.GetFromJsonAsync<Health>(new Uri(baseUri, "api/health"), Json); }
        catch (HttpRequestException e) when (e.GetBaseException() is SocketException { SocketErrorCode: SocketError.ConnectionRefused }) { return false; }
        catch (Exception e) when (e is HttpRequestException or JsonException or NotSupportedException) { health = null; }
        if (health is not { Ok: true } || !string.Equals(health.ProjectRoot, root, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException($"連接埠 {Port} 正被其他程式使用。");
        return true;
    }

    public async Task EnsureServerAsync()
    {
        var root = FindRoot();
        if (await IsReadyAsync(root)) return;
        var info = new ProcessStartInfo("node.exe", "src/server.mjs")
        {
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
        };
        info.Environment["HOST"] = "127.0.0.1";
        info.Environment["PORT"] = Port.ToString();
        // Deliberately left running on exit so the AI clients stay connected.
        using var node = Process.Start(info)!;
        for (var i = 0; i < 40; i++)
        {
            await Task.Delay(250);
            if (await IsReadyAsync(root)) return;
            if (node.HasExited) break;
        }
        throw new InvalidOperationException("伺服器沒有成功啟動，請在專案資料夾執行 npm start 查看錯誤。");
    }

    /// <summary>Receives state until cancelled, reconnecting after any drop.</summary>
    public async Task ListenAsync(CancellationToken stop)
    {
        var address = new UriBuilder(baseUri) { Scheme = "ws", Path = "/ws" }.Uri;
        var buffer = new byte[64 * 1024];
        while (!stop.IsCancellationRequested)
        {
            try
            {
                using var socket = new ClientWebSocket();
                socket.Options.Proxy = null;
                await socket.ConnectAsync(address, stop);
                current = socket;
                ConnectionChanged?.Invoke(true);
                while (true)
                {
                    using var data = new MemoryStream();
                    WebSocketReceiveResult part;
                    do
                    {
                        part = await socket.ReceiveAsync(buffer, stop);
                        data.Write(buffer, 0, part.Count);
                    } while (!part.EndOfMessage);
                    if (part.MessageType == WebSocketMessageType.Close) break;
                    var envelope = JsonSerializer.Deserialize<Envelope>(data.ToArray(), Json);
                    if (envelope?.State != null) StateReceived?.Invoke(envelope.State);
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { return; }
            catch (Exception e) when (e is WebSocketException or JsonException or IOException) { Debug.WriteLine(e); }
            current = null;
            ConnectionChanged?.Invoke(false);
            try { await Task.Delay(1500, stop); } catch (OperationCanceledException) { return; }
        }
    }

    /// <summary>Sends a live action (move, status, typing...). Returns false when not connected.</summary>
    public async Task<bool> SendAsync(object action)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(action, Json);
        await sendLock.WaitAsync();
        try
        {
            if (current is not { State: WebSocketState.Open } socket) return false;
            await socket.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None);
            return true;
        }
        catch (Exception e) when (e is WebSocketException or ObjectDisposedException or InvalidOperationException) { return false; }
        finally { sendLock.Release(); }
    }

    public async Task SpeakAsync(string message, int? replyTo, string roomId)
    {
        using var response = await http.PostAsJsonAsync(new Uri(baseUri, "api/speak"), new { agentId = "you", message, replyTo, roomId }, Json);
        response.EnsureSuccessStatusCode();
    }

    public async Task<string> CreateRoomAsync(string name, string projectPath)
    {
        using var response = await http.PostAsJsonAsync(new Uri(baseUri, "api/rooms"), new { name, projectPath }, Json);
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Json);
        return body.GetProperty("room").GetProperty("id").GetString()!;
    }

    /// <summary>Adds the chat room's tools to the settings in the room's project folder, for conversations opened by hand.</summary>
    public async Task ConnectProjectAsync(string roomId)
    {
        using var response = await http.PostAsJsonAsync(new Uri(baseUri, $"api/rooms/{Uri.EscapeDataString(roomId)}/connect"), new { }, Json);
        response.EnsureSuccessStatusCode();
    }

    public sealed record SessionResult(string Tool, bool Ok, string Note);

    /// <summary>Opens a new session for each tool in the room's folder and has it join. Each of helpers becomes one more AI of that kind, such as claude-2.</summary>
    public async Task<List<SessionResult>> StartSessionsAsync(string roomId, IEnumerable<string> tools, IEnumerable<string>? helpers = null)
    {
        // Starting an app that is closed can take a while.
        using var patient = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(120) };
        using var response = await patient.PostAsJsonAsync(new Uri(baseUri, $"api/rooms/{Uri.EscapeDataString(roomId)}/sessions"), new { tools, helpers = helpers ?? [] }, Json);
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Json);
        return body.GetProperty("results").Deserialize<List<SessionResult>>(Json)!;
    }

    /// <summary>Every AI conversation on this computer, running ones first.</summary>
    public async Task<SessionListing> GetSessionsAsync() =>
        (await http.GetFromJsonAsync<SessionListing>(new Uri(baseUri, "api/sessions"), Json))!;

    Uri SessionUri(string tool, string id, string action) => new(baseUri, $"api/sessions/{tool}/{Uri.EscapeDataString(id)}/{action}");

    public async Task<List<SessionMessage>> GetSessionMessagesAsync(string tool, string id) =>
        (await http.GetFromJsonAsync<JsonElement>(SessionUri(tool, id, "messages"), Json)).GetProperty("messages").Deserialize<List<SessionMessage>>(Json)!;

    public async Task<byte[]> GetSessionImageAsync(string tool, string id, string key)
    {
        using var patient = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(30) };
        return await patient.GetByteArrayAsync(SessionUri(tool, id, "images/" + Uri.EscapeDataString(key)));
    }

    /// <summary>Shows a conversation in its own app. Returns what to do next, or what went wrong.</summary>
    public Task<(bool Ok, string Text)> OpenSessionAsync(string tool, string id) => AskSessionAsync(tool, id, "open", "沒有開成，請再試一次。");

    /// <summary>Moves a closed terminal conversation to the Claude desktop app.</summary>
    public Task<(bool Ok, string Text)> MoveSessionAsync(string tool, string id) => AskSessionAsync(tool, id, "move", "沒有搬成，請再試一次。");

    async Task<(bool Ok, string Text)> AskSessionAsync(string tool, string id, string what, string failed)
    {
        using var patient = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(100) };
        using var response = await patient.PostAsync(SessionUri(tool, id, what), null);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Json);
        string Read(string name) => body.TryGetProperty(name, out var value) ? value.GetString() ?? "" : "";
        if (response.IsSuccessStatusCode) return (true, Read("note"));
        return (false, Read("error") is { Length: > 0 } error ? error : failed);
    }

    /// <summary>How sending went. <c>Unsure</c> means the text may have arrived anyway.</summary>
    public sealed record SendResult(bool Ok, string Text, bool Unsure);

    /// <summary>Sends text and pictures to a conversation. The same request id is never sent twice.</summary>
    public async Task<SendResult> SendToSessionAsync(string tool, string id, string text, IReadOnlyList<string> images, string requestId)
    {
        using var patient = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(150) };
        using var response = await patient.PostAsJsonAsync(SessionUri(tool, id, "send"), new { text, images, requestId }, Json);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Json);
        return response.IsSuccessStatusCode
            ? new(true, body.GetProperty("note").GetString() ?? "", false)
            : new(false, body.GetProperty("error").GetString() ?? "", body.TryGetProperty("unsure", out var unsure) && unsure.GetBoolean());
    }

    /// <summary>Stores a pasted picture with the office's data and returns its path.</summary>
    public async Task<string> SaveImageAsync(byte[] png)
    {
        using var content = new ByteArrayContent(png);
        content.Headers.ContentType = new("image/png");
        using var response = await http.PostAsync(new Uri(baseUri, "api/images"), content);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonElement>(Json)).GetProperty("path").GetString()!;
    }

    public async Task RenameRoomAsync(string id, string name)
    {
        using var response = await http.PatchAsJsonAsync(new Uri(baseUri, "api/rooms/" + Uri.EscapeDataString(id)), new { name }, Json);
        response.EnsureSuccessStatusCode();
    }

    public async Task DeleteRoomAsync(string id)
    {
        using var response = await http.DeleteAsync(new Uri(baseUri, "api/rooms/" + Uri.EscapeDataString(id)));
        response.EnsureSuccessStatusCode();
    }
}
