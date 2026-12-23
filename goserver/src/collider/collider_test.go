package collider

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/net/websocket"
)

// mockRWC records what the server writes to a connection.
type mockRWC struct {
	mu     sync.Mutex
	msgs   []string
	closed bool
}

func (m *mockRWC) Read(p []byte) (int, error) { return 0, errors.New("not readable") }

func (m *mockRWC) Write(p []byte) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return 0, errors.New("closed")
	}
	m.msgs = append(m.msgs, string(p))
	return len(p), nil
}

func (m *mockRWC) Close() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closed = true
	return nil
}

func (m *mockRWC) sent() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.msgs...)
}

func (m *mockRWC) isClosed() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed
}

// payloads decodes the "msg" fields of the server messages.
func (m *mockRWC) payloads() []string {
	var out []string
	for _, s := range m.sent() {
		var sm wsServerMsg
		json.Unmarshal([]byte(s), &sm)
		out = append(out, sm.Msg)
	}
	return out
}

func waitFor(t *testing.T, what string, f func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !f() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (rt *roomTable) locked(f func()) {
	rt.lock.Lock()
	defer rt.lock.Unlock()
	f()
}

func (rt *roomTable) roomCount() (n int) {
	rt.locked(func() { n = len(rt.rooms) })
	return
}

func (rt *roomTable) hasClient(rid, cid string) (ok bool) {
	rt.locked(func() {
		if r := rt.rooms[rid]; r != nil {
			ok = r.clients[cid] != nil
		}
	})
	return
}

func (rt *roomTable) isRegistered(rid, cid string) (ok bool) {
	rt.locked(func() {
		if r := rt.rooms[rid]; r != nil && r.clients[cid] != nil {
			ok = r.clients[cid].registered()
		}
	})
	return
}

// ---- client ----

func TestClientRespondDropsWhenOffline(t *testing.T) {
	c := newClient("a", "", nil)
	c.respond("ping")
	if len(c.msgs) != 0 {
		t.Fatalf("respond() to an offline client queued %v; the queue holds messages from the client", c.msgs)
	}
}

func TestClientMaxQueuedMsg(t *testing.T) {
	c := newClient("abc", "", nil)
	for i := 0; i < maxQueuedMsgCount; i++ {
		if err := c.enqueue("msg"); err != nil {
			t.Fatalf("enqueue failed after %d calls: %v", i, err)
		}
	}
	if err := c.enqueue("msg"); err == nil {
		t.Fatal("enqueue past maxQueuedMsgCount succeeded")
	}
}

func TestClientRemoveSessionRefs(t *testing.T) {
	c := newClient("a", "", nil)
	c.enqueue(`{"name":"x","Body":{"name":"remoteClientRegistered","sessionId":"gone"}}`)
	c.enqueue(`{"name":"x","Body":{"name":"remoteClientRegistered","sessionId":"live"}}`)
	c.enqueue(`not json`)
	c.removeSessionRefs([]string{"live"})
	if len(c.msgs) != 2 || strings.Contains(c.msgs[0], "gone") {
		t.Fatalf("msgs after removeSessionRefs = %v", c.msgs)
	}
}

// ---- room table ----

func TestQueuedMessagesDeliveredOnRegister(t *testing.T) {
	rt := newRoomTable(time.Second, "")
	a, b := &mockRWC{}, &mockRWC{}
	rt.register("r", "room", "a", "", a)
	rt.send("r", "a", "offer", true)
	rt.register("r", "room", "b", "", b)

	if got := b.payloads(); len(got) != 1 || got[0] != "offer" {
		t.Fatalf("b received %v, want [offer]", got)
	}
}

func TestBroadcastSkipsOfflineClients(t *testing.T) {
	rt := newRoomTable(time.Minute, "")
	a, b := &mockRWC{}, &mockRWC{}
	rt.register("r", "room", "a", "", a)
	rt.register("r", "room", "b", "", b)
	rt.deregister("r", "b", b) // b is in its reconnect grace period
	rt.broadcast("r", "a", "hello")

	var queued int
	rt.locked(func() { queued = len(rt.rooms["r"].clients["b"].msgs) })
	if queued != 0 {
		t.Fatalf("broadcast queued %d messages on the offline client; they would be sent on as if from it", queued)
	}
}

// A client that reconnects must keep its new connection when the old one closes.
func TestStaleConnectionDoesNotDeregisterReconnectedClient(t *testing.T) {
	rt := newRoomTable(time.Minute, "")
	oldConn, newConn := &mockRWC{}, &mockRWC{}
	rt.register("r", "room", "a", "", oldConn)
	rt.register("r", "room", "a", "", newConn)
	rt.deregister("r", "a", oldConn)

	if newConn.isClosed() || !rt.isRegistered("r", "a") {
		t.Fatal("closing the old connection deregistered the reconnected client")
	}
}

func TestUnregisteredClientAndRoomRemovedAfterTimeout(t *testing.T) {
	rt := newRoomTable(50*time.Millisecond, "")
	conn := &mockRWC{}
	rt.register("r", "room", "a", "", conn)
	rt.deregister("r", "a", conn)
	if !rt.hasClient("r", "a") {
		t.Fatal("client removed before its reconnect timeout")
	}
	waitFor(t, "room removal", func() bool { return rt.roomCount() == 0 })
}

func TestHTTPSendToMissingRoomIsCleanedUp(t *testing.T) {
	rt := newRoomTable(50*time.Millisecond, "")
	rt.send("r", "a", "hi", true)
	if !rt.hasClient("r", "a") {
		t.Fatal("persistent send did not queue the message")
	}
	waitFor(t, "room removal", func() bool { return rt.roomCount() == 0 })

	rt.send("r2", "a", "hi", false)
	if rt.roomCount() != 0 {
		t.Fatal("a non persistent send left an empty room behind")
	}
}

func TestCommandsDoNotCreateRooms(t *testing.T) {
	rt := newRoomTable(time.Minute, "")
	rt.touch("x", "a")
	rt.broadcast("x", "a", "m")
	rt.sendToClient("x", "a", "b", "m")
	rt.listRoomClients("x", "a", "")
	rt.pingResponseHandler("x", "a", "")
	rt.sessionUpdate("x", "[]")
	rt.sendNamedOkResponse("x", "a", "register")
	if n := rt.roomCount(); n != 0 {
		t.Fatalf("commands on a missing room created %d rooms", n)
	}
}

func TestRoomCapacity(t *testing.T) {
	rt := newRoomTable(time.Minute, "")
	for i := 0; i < maxRoomCapacity; i++ {
		if err := rt.register("r", "room", string(rune('A'+i)), "", &mockRWC{}); err != nil {
			t.Fatalf("register %d failed: %v", i, err)
		}
	}
	if err := rt.register("r", "room", "extra", "", &mockRWC{}); err == nil {
		t.Fatal("register past the room capacity succeeded")
	}
	if err := rt.register("new", "room", "", "", &mockRWC{}); err == nil || rt.roomCount() != 1 {
		t.Fatal("a failed register left an empty room behind")
	}
}

// ---- reachability monitor ----

func withMonitorTimeout(t *testing.T, d time.Duration) {
	old := monitorTimeout
	monitorTimeout = d
	t.Cleanup(func() { monitorTimeout = old })
}

func TestMonitorRunsOneCycleAndRemovesSilentClients(t *testing.T) {
	withMonitorTimeout(t, 100*time.Millisecond)
	rt := newRoomTable(time.Minute, "")
	a, b := &mockRWC{}, &mockRWC{}
	rt.register("r", "room", "a", "", a)
	rt.register("r", "room", "b", "", b)

	// Each register used to start another ping cycle.
	var pings int
	for _, m := range a.payloads() {
		if strings.Contains(m, `"ping"`) {
			pings++
		}
	}
	if pings != 1 {
		t.Fatalf("a got %d pings after two registrations, want 1 (one monitor cycle)", pings)
	}

	// Both count as active in the first cycle; then only a answers.
	time.Sleep(150 * time.Millisecond)
	if !rt.hasClient("r", "a") || !rt.hasClient("r", "b") {
		t.Fatal("clients that registered during the cycle were removed")
	}
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(20 * time.Millisecond):
				rt.pingResponseHandler("r", "a", "")
			}
		}
	}()
	waitFor(t, "removal of the silent client", func() bool { return !rt.hasClient("r", "b") })
	if !b.isClosed() {
		t.Fatal("the silent client's connection was not closed")
	}
	if !rt.hasClient("r", "a") {
		t.Fatal("the answering client was removed")
	}
	if got := strings.Join(a.payloads(), " "); !strings.Contains(got, "unreachable_client") {
		t.Fatalf("a was not told about the unreachable client: %s", got)
	}
}

func TestMonitorRemovesEmptyRoom(t *testing.T) {
	withMonitorTimeout(t, 50*time.Millisecond)
	rt := newRoomTable(time.Minute, "")
	rt.register("r", "room", "a", "", &mockRWC{})
	waitFor(t, "room removal", func() bool { return rt.roomCount() == 0 })
}

// ---- room server notifications ----

func TestRoomServerNotifiedInBackground(t *testing.T) {
	var mu sync.Mutex
	var paths []string
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-release // a slow room server
		mu.Lock()
		paths = append(paths, r.URL.Path)
		mu.Unlock()
	}))
	defer srv.Close()
	defer close(release)

	rt := newRoomTable(time.Minute, srv.URL)
	rt.register("r", "room", "a", "", &mockRWC{})
	done := make(chan struct{})
	go func() { rt.remove("r", "a"); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("remove waited for the room server")
	}
	release <- struct{}{}
	release <- struct{}{}
	waitFor(t, "notifications", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(paths) == 2
	})
	got := strings.Join(paths, " ")
	if !strings.Contains(got, "/bye/r/a") || !strings.Contains(got, "/removeRoom/r") {
		t.Fatalf("room server got %v", paths)
	}
}

// ---- websocket and HTTP endpoints ----

type wsTest struct {
	t   *testing.T
	c   *Collider
	srv *httptest.Server
}

func newWsTest(t *testing.T) *wsTest {
	c := NewCollider("")
	srv := httptest.NewServer(c.Handler())
	t.Cleanup(srv.Close)
	return &wsTest{t: t, c: c, srv: srv}
}

func (w *wsTest) dial() *websocket.Conn {
	w.t.Helper()
	url := "ws" + strings.TrimPrefix(w.srv.URL, "http") + "/ws"
	conn, err := websocket.Dial(url, "", "http://localhost/")
	if err != nil {
		w.t.Fatalf("dial: %v", err)
	}
	w.t.Cleanup(func() { conn.Close() })
	return conn
}

func (w *wsTest) write(conn *websocket.Conn, m wsClientMsg) {
	w.t.Helper()
	if err := websocket.JSON.Send(conn, m); err != nil {
		w.t.Fatalf("send: %v", err)
	}
}

func (w *wsTest) read(conn *websocket.Conn) (wsServerMsg, error) {
	conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var m wsServerMsg
	err := websocket.JSON.Receive(conn, &m)
	return m, err
}

// readUntil skips server messages until one whose msg contains |want|.
func (w *wsTest) readUntil(conn *websocket.Conn, want string) wsServerMsg {
	w.t.Helper()
	for {
		m, err := w.read(conn)
		if err != nil {
			w.t.Fatalf("waiting for %q: %v", want, err)
		}
		if strings.Contains(m.Msg, want) || strings.Contains(m.Error, want) {
			return m
		}
	}
}

func (w *wsTest) register(rid, cid, rtype string) *websocket.Conn {
	w.t.Helper()
	conn := w.dial()
	w.write(conn, wsClientMsg{Cmd: "register", RoomID: rid, ClientID: cid, RoomType: rtype})
	w.readUntil(conn, `register`)
	return conn
}

func TestWsSendToOtherAndBroadcast(t *testing.T) {
	w := newWsTest(t)
	a := w.register("r", "a", "")
	b := w.register("r", "b", "")

	w.write(a, wsClientMsg{Cmd: "send-to-other", RoomID: "r", ClientID: "a", OtherID: "b", Msg: "offer"})
	if m := w.readUntil(b, "offer"); m.Msg != "offer" {
		t.Fatalf("b got %q", m.Msg)
	}
	// The video client sends broadcast without roomid and clientid.
	w.write(a, wsClientMsg{Cmd: "broadcast", Msg: "chat"})
	w.readUntil(b, `"body":"chat"`)
}

// Fields of one message used to leak into the next one, which was decoded
// into the same struct.
func TestWsMessageFieldsDoNotLeak(t *testing.T) {
	w := newWsTest(t)
	a := w.register("r", "a", "")
	b := w.register("r", "b", "")

	w.write(a, wsClientMsg{Cmd: "send-to-other", RoomID: "r", ClientID: "a", OtherID: "b", Msg: "first"})
	w.readUntil(b, "first")
	w.write(a, wsClientMsg{Cmd: "send-to-other", RoomID: "r", ClientID: "a", Msg: "second"})
	w.write(a, wsClientMsg{Cmd: "send-to-other", RoomID: "r", ClientID: "a", OtherID: "b", Msg: "third"})
	if m := w.readUntil(b, "d"); m.Msg != "third" {
		t.Fatalf("b got %q; a message without otherid reached it", m.Msg)
	}
}

func TestWsConsoleConnectionRegistersInManyRooms(t *testing.T) {
	w := newWsTest(t)
	op := w.dial()
	for _, rid := range []string{"board", "widget1", "widget2"} {
		w.write(op, wsClientMsg{Cmd: "register", RoomID: rid, RoomType: "app", ClientID: "operator", ClientType: "operator"})
		w.readUntil(op, "register")
	}
	w.register("widget2", "guest_1", "app")
	w.readUntil(op, "guest_1") // client list update

	op.Close()
	waitFor(t, "deregistration", func() bool {
		return !w.c.roomTable.isRegistered("board", "operator") &&
			!w.c.roomTable.isRegistered("widget1", "operator") &&
			!w.c.roomTable.isRegistered("widget2", "operator")
	})
}

func TestWsDuplicateVideoRoomRegisterRejected(t *testing.T) {
	w := newWsTest(t)
	a := w.register("r", "a", "")
	w.write(a, wsClientMsg{Cmd: "register", RoomID: "r2", ClientID: "a"})
	w.readUntil(a, "Duplicated register")
	if _, err := w.read(a); err == nil {
		t.Fatal("connection still open after a duplicated register")
	}
}

func TestWsReconnectKeepsNewConnection(t *testing.T) {
	w := newWsTest(t)
	other := w.register("r", "b", "")
	first := w.register("r", "a", "")
	second := w.register("r", "a", "")
	first.Close()
	time.Sleep(100 * time.Millisecond)

	w.write(other, wsClientMsg{Cmd: "send-to-other", RoomID: "r", ClientID: "b", OtherID: "a", Msg: "still-here"})
	w.readUntil(second, "still-here")
}

func TestWsOversizedMessageClosesConnection(t *testing.T) {
	w := newWsTest(t)
	a := w.register("r", "a", "")
	w.write(a, wsClientMsg{Cmd: "broadcast", Msg: strings.Repeat("x", maxMessageBytes+1)})
	for {
		if _, err := w.read(a); err != nil {
			break
		}
	}
	waitFor(t, "deregistration", func() bool { return !w.c.roomTable.isRegistered("r", "a") })
}

func TestWsUnregisteredSendRejected(t *testing.T) {
	w := newWsTest(t)
	a := w.dial()
	w.write(a, wsClientMsg{Cmd: "send", Msg: "x"})
	w.readUntil(a, "not registered")
}

func TestHTTPPostQueuedThenDelivered(t *testing.T) {
	w := newWsTest(t)
	resp, err := http.Post(w.srv.URL+"/r/a?x=1", "text/plain", strings.NewReader("queued"))
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("POST: %v %v", resp, err)
	}
	// The queued message arrives before the register response.
	b := w.dial()
	w.write(b, wsClientMsg{Cmd: "register", RoomID: "r", ClientID: "b"})
	w.readUntil(b, "queued")
}

func TestHTTPDelete(t *testing.T) {
	w := newWsTest(t)
	a := w.register("r", "a", "")
	req, _ := http.NewRequest("DELETE", w.srv.URL+"/r/a", nil)
	if _, err := http.DefaultClient.Do(req); err != nil {
		t.Fatal(err)
	}
	for {
		if _, err := w.read(a); err != nil {
			break
		}
	}
	waitFor(t, "room removal", func() bool { return w.c.roomTable.roomCount() == 0 })
}

func TestHTTPRejectsOversizedBodyAndBadPaths(t *testing.T) {
	w := newWsTest(t)
	resp, err := http.Post(w.srv.URL+"/r/a", "text/plain", strings.NewReader(strings.Repeat("x", maxMessageBytes+1)))
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode == 200 {
		t.Fatal("oversized body accepted")
	}
	for _, path := range []string{"/r", "/r/a/b", "//a", "/" + strings.Repeat("r", maxIDLength+1) + "/a"} {
		resp, err := http.Post(w.srv.URL+path, "text/plain", strings.NewReader("m"))
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode == 200 {
			t.Fatalf("POST %s accepted", path)
		}
	}
	if n := w.c.roomTable.roomCount(); n != 0 {
		t.Fatalf("rejected requests created %d rooms", n)
	}
}

func TestStatus(t *testing.T) {
	w := newWsTest(t)
	w.register("r", "a", "")
	resp, err := http.Get(w.srv.URL + "/status")
	if err != nil {
		t.Fatal(err)
	}
	var rp statusReport
	json.NewDecoder(resp.Body).Decode(&rp)
	if rp.OpenWs != 1 || rp.TotalWs != 1 {
		t.Fatalf("status = %+v", rp)
	}
}
