package collider

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/websocket"
)

const testSecret = "s3cret"

// The room server (videochat/views/security.py) must compute the same tokens.
func TestTokensMatchTheRoomServer(t *testing.T) {
	ts := tokenSigner{secret: []byte(testSecret)}
	if got := ts.clientToken("room1", "abc"); got != "8d0c8252941b76fd69958f6f9325534e" {
		t.Fatalf("clientToken = %s", got)
	}
	if got := ts.sessionUpdateToken("room1"); got != "3b3b5ad491cb37c36fe139574de85303" {
		t.Fatalf("sessionUpdateToken = %s", got)
	}
}

func newSecureWsTest(t *testing.T) *wsTest {
	c := NewCollider("")
	c.SetSecret(testSecret)
	srv := httptest.NewServer(c.Handler())
	t.Cleanup(srv.Close)
	return &wsTest{t: t, c: c, srv: srv}
}

func (w *wsTest) registerWithToken(rid, cid string) *websocket.Conn {
	w.t.Helper()
	conn := w.dial()
	w.write(conn, wsClientMsg{Cmd: "register", RoomID: rid, ClientID: cid, Token: w.c.tokens.clientToken(rid, cid)})
	w.readUntil(conn, "register")
	return conn
}

func TestRegisterNeedsToken(t *testing.T) {
	w := newSecureWsTest(t)
	for _, token := range []string{"", "nope", w.c.tokens.clientToken("r", "other")} {
		conn := w.dial()
		w.write(conn, wsClientMsg{Cmd: "register", RoomID: "r", ClientID: "a", Token: token})
		w.readUntil(conn, "Invalid client token")
	}
	if w.c.roomTable.roomCount() != 0 {
		t.Fatal("a refused register created a room")
	}
	w.registerWithToken("r", "a")

	// Console rooms have no tokens, but can't be used to enter a video room.
	conn := w.dial()
	w.write(conn, wsClientMsg{Cmd: "register", RoomID: "r", RoomType: "app", ClientID: "x"})
	w.readUntil(conn, "Room type mismatch")
	w.register("board", "operator", "app")
}

func TestVideoClientsSpeakOnlyForThemselves(t *testing.T) {
	w := newSecureWsTest(t)
	a := w.registerWithToken("r", "a")
	b := w.registerWithToken("r", "b")

	// a claims to be b and sends to itself: as a, that is a self-send, which
	// fails. Had the claim been believed, a would receive it from "b".
	w.write(a, wsClientMsg{Cmd: "send-to-other", RoomID: "r", ClientID: "b", OtherID: "a", Msg: "spoofed"})
	w.write(b, wsClientMsg{Cmd: "send-to-other", RoomID: "r", ClientID: "b", OtherID: "a", Msg: "real"})
	if m := w.readUntil(a, "e"); m.Msg != "real" {
		t.Fatalf("a got %q", m.Msg)
	}

	// An outsider can't act in the room at all.
	outsider := w.dial()
	w.write(outsider, wsClientMsg{Cmd: "send-to-other", RoomID: "r", ClientID: "x", OtherID: "b", Msg: "hi"})
	w.readUntil(outsider, "Not registered")
}

func TestHTTPNeedsToken(t *testing.T) {
	w := newSecureWsTest(t)
	post := func(path, body string) int {
		resp, err := http.Post(w.srv.URL+path, "text/plain", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if code := post("/r/a", "m"); code != http.StatusForbidden {
		t.Fatalf("POST without token: %d", code)
	}
	if code := post("/r/a?ct="+w.c.tokens.clientToken("r", "b"), "m"); code != http.StatusForbidden {
		t.Fatalf("POST with another client's token: %d", code)
	}
	if code := post("/r/a?x=1&ct="+w.c.tokens.clientToken("r", "a"), "m"); code != http.StatusOK {
		t.Fatalf("POST with token: %d", code)
	}
	if code := post("/session-update/r", "[]"); code != http.StatusForbidden {
		t.Fatalf("session-update without token: %d", code)
	}
	if code := post("/session-update/r?y=1&ct="+w.c.tokens.sessionUpdateToken("r"), "[]"); code != http.StatusOK {
		t.Fatalf("session-update with token: %d", code)
	}
}

func TestLeaveNotificationCarriesToken(t *testing.T) {
	withMonitorTimeout(t, 50*time.Millisecond)
	got := make(chan string, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r.URL.RequestURI()
	}))
	defer srv.Close()

	rt := newRoomTable(time.Minute, srv.URL)
	rt.tokens = tokenSigner{secret: []byte(testSecret)}
	rt.register("r", "room", "a", "", &mockRWC{})
	want := "/leave/r/a?ct=" + rt.tokens.clientToken("r", "a")
	deadline := time.After(3 * time.Second)
	for {
		select {
		case uri := <-got:
			if uri == want {
				return
			}
		case <-deadline:
			t.Fatalf("no %s", want)
		}
	}
}

// The console (operators, widget visitors) registers with roomtype
// "client_board" and has no client tokens: that must keep working when the
// collider checks the tokens of video rooms.
func TestConsoleWorksWithTokensOn(t *testing.T) {
	w := newSecureWsTest(t)
	op := w.dial()
	for _, rid := range []string{"board", "widget1"} {
		w.write(op, wsClientMsg{Cmd: "register", RoomID: rid, RoomType: "client_board", ClientID: "operator", ClientType: "admin"})
		w.readUntil(op, "register")
	}
	guest := w.dial()
	w.write(guest, wsClientMsg{Cmd: "register", RoomID: "widget1", RoomType: "client_board", ClientID: "guest_1", ClientType: "guest"})
	w.readUntil(guest, "register")

	w.write(guest, wsClientMsg{Cmd: "send-to-other", RoomID: "widget1", RoomType: "client_board", ClientID: "guest_1", OtherID: "operator", Msg: "request-call"})
	w.readUntil(op, "request-call")
	w.write(op, wsClientMsg{Cmd: "send-to-other", RoomID: "widget1", RoomType: "client_board", ClientID: "operator", OtherID: "guest_1", Msg: "accept-call-request"})
	w.readUntil(guest, "accept-call-request")
}
