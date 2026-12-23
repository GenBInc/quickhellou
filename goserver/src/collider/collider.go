// Copyright (c) 2014 The WebRTC project authors. All Rights Reserved.
// Use of this source code is governed by a BSD-style license
// that can be found in the LICENSE file in the root of the source
// tree.

// Package collider implements a signaling server based on WebSocket.
package collider

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"html"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/websocket"
)

const registerTimeoutSec = 5

// This is a temporary solution to avoid holding a zombie connection forever, by
// setting a 1 day timeout on reading from the WebSocket connection.
const wsReadTimeoutSec = 60 * 60 * 24

// maxMessageBytes caps one websocket message or HTTP request body. SDP offers,
// the largest messages, are a few kilobytes.
const maxMessageBytes = 128 << 10

// maxIDLength caps room and client ids.
const maxIDLength = 128

// maxRegistrationsPerConn caps the rooms one connection registers in. A
// console operator registers in every widget room of the board.
const maxRegistrationsPerConn = 256

// Collider type declaration
type Collider struct {
	*roomTable
	dash   *dashboard
	tokens tokenSigner
}

// NewCollider creates new Collider instance
func NewCollider(rs string) *Collider {
	return &Collider{
		roomTable: newRoomTable(time.Second*registerTimeoutSec, rs),
		dash:      newDashboard(),
	}
}

// SetSecret turns on the client token checks of video rooms (see tokens.go).
// The secret must equal the room server's COLLIDER_SECRET.
func (c *Collider) SetSecret(secret string) {
	c.tokens = tokenSigner{secret: []byte(secret)}
	c.roomTable.tokens = c.tokens
}

// Handler returns the HTTP handler serving the websocket, status and message endpoints.
func (c *Collider) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/ws", websocket.Handler(c.wsHandler))
	mux.HandleFunc("/status", c.httpStatusHandler)
	mux.HandleFunc("/", c.httpHandler)
	return mux
}

// Run starts the collider server and blocks the thread until the program exits.
func (c *Collider) Run(p int, useTLS bool) {
	var e error

	server := &http.Server{
		Addr:              ":" + strconv.Itoa(p),
		Handler:           c.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    16 << 10,
	}
	if useTLS {
		server.TLSConfig = &tls.Config{
			MinVersion: tls.VersionTLS12,
			// TLS 1.2 suites with forward secrecy and AEAD only. TLS 1.3
			// suites are not configurable and are all safe.
			CipherSuites: []uint16{
				tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
				tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
				tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
				tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
				tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256,
				tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
			},
		}
		e = server.ListenAndServeTLS(envOr("CERT_FILE", "/goserver/ssl/localhost.crt"), envOr("KEY_FILE", "/goserver/ssl/localhost.key"))
	} else {
		e = server.ListenAndServe()
	}

	if e != nil {
		log.Fatal("Run: " + e.Error())
	}
}

// httpStatusHandler is a HTTP handler that handles GET requests to get the
// status of collider.
func (c *Collider) httpStatusHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Add("Access-Control-Allow-Origin", "*")
	w.Header().Add("Access-Control-Allow-Methods", "GET")

	rp := c.dash.getReport(c.roomTable)
	enc := json.NewEncoder(w)
	if err := enc.Encode(rp); err != nil {
		err = errors.New("Failed to encode to JSON: err=" + err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		c.dash.onHTTPErr(err)
	}
}

// httpHandler is a HTTP handler that handles GET/POST/DELETE requests.
// POST request to path "/$ROOMID/$CLIENTID" is used to send a message to the other client of the room.
// $CLIENTID is the source client ID.
// The request body is the message to send; the body "DELETE" removes the client.
// DELETE request to path "/$ROOMID/$CLIENTID" is used to delete all records of a client, including the queued message from the client.
// POST request to path "/session-update/$ROOMID" drops queued messages of sessions that no longer exist.
// "OK" is returned if the request is valid.
func (c *Collider) httpHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Add("Access-Control-Allow-Origin", "*")
	w.Header().Add("Access-Control-Allow-Methods", "POST, DELETE")
	p := strings.Split(r.URL.Path, "/")

	if len(p) != 3 || p[1] == "" || p[2] == "" || len(p[1]) > maxIDLength || len(p[2]) > maxIDLength {
		c.httpError("Invalid path: "+html.EscapeString(r.URL.Path), w)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxMessageBytes)

	token := r.URL.Query().Get("ct")

	if r.Method == "POST" && p[1] == "session-update" {
		rid := p[2]
		if !c.tokens.valid(token, c.tokens.sessionUpdateToken(rid)) {
			c.httpForbidden(w)
			return
		}
		body, e := io.ReadAll(r.Body)
		if e != nil {
			c.httpError("Failed to read session update body: "+e.Error(), w)
			return
		}
		c.roomTable.sessionUpdate(rid, string(body))
		w.WriteHeader(200)
		return
	}

	rid, cid := p[1], p[2]
	if r.Method != "OPTIONS" && !c.tokens.valid(token, c.tokens.clientToken(rid, cid)) {
		c.httpForbidden(w)
		return
	}

	switch r.Method {
	case "POST":
		body, err := io.ReadAll(r.Body)
		if err != nil {
			c.httpError("Failed to read request body: "+err.Error(), w)
			return
		}
		m := string(body)
		if m == "" {
			c.httpError("Empty request body", w)
			return
		}
		if m == "DELETE" {
			c.roomTable.remove(rid, cid)
			break
		}
		if err := c.roomTable.send(rid, cid, m, true); err != nil {
			c.httpError("Failed to send the message: "+err.Error(), w)
			return
		}
	case "DELETE":
		c.roomTable.remove(rid, cid)
	case "OPTIONS":
		return
	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	io.WriteString(w, "OK\n")
}

// wsHandler is a WebSocket server that handles requests from the WebSocket client in the form of:
// 1. { 'cmd': 'register', 'roomid': $ROOM, 'roomtype': $ROOM_TYPE 'clientid': $CLIENT', 'clienttype': $CLIENT_TYPE' },
// which binds the WebSocket client to a client ID and room ID.
// A connection joins at most one video room ('roomtype' 'room', the default),
// and any number of console rooms ('app', 'client_board').
// or
// 2. { 'cmd': 'send', 'msg': $MSG }, which queues the message for the other client of the room.
// It should be sent to the server only after 'regiser' has been sent.
// or
// 3. {cmd:'list-clients','roomid':$ROOM, 'clientid': $CLIENT'}
// get list of clients associated to given room
// or
// 4. {cmd:'send-to-other','roomid':$ROOM, 'clientid': $CLIENT', 'otherid': $OTHER'}
// sends message to other client
// or
// 5. {cmd:'ping','roomid':$ROOM, 'clientid': $CLIENT'}
// or
// 6. {cmd:'session_update','roomid':$ROOM, 'clientid': $CLIENT'}
//
// A command without 'roomid' or 'clientid' applies to the room and client the
// connection registered last.
//
// Unexpected messages will cause the WebSocket connection to be closed.
func (c *Collider) wsHandler(ws *websocket.Conn) {
	ws.MaxPayloadBytes = maxMessageBytes

	// registrations maps the room ids this connection registered in to the
	// client id it registered with. videoRoom is its video room, if any.
	registrations := map[string]string{}
	var videoRoom, lastRid, lastCid string

	defer func() {
		for rid, cid := range registrations {
			c.roomTable.deregister(rid, cid, ws)
		}
		ws.Close()
	}()

	for {
		err := ws.SetReadDeadline(time.Now().Add(time.Duration(wsReadTimeoutSec) * time.Second))
		if err != nil {
			c.wsError("ws.SetReadDeadline error: "+err.Error(), ws)
			return
		}

		var msg wsClientMsg
		err = websocket.JSON.Receive(ws, &msg)
		if err != nil {
			if err != io.EOF {
				c.wsError("websocket.JSON.Receive error: "+err.Error(), ws)
			}
			return
		}
		if len(msg.RoomID) > maxIDLength || len(msg.ClientID) > maxIDLength || len(msg.OtherID) > maxIDLength {
			c.wsError("Invalid request: id too long", ws)
			return
		}
		if msg.RoomType == "" {
			msg.RoomType = "room"
		}
		// Commands that name no room or client act for the last registration.
		rid, cid := msg.RoomID, msg.ClientID
		if rid == "" {
			rid = lastRid
		}
		if cid == "" {
			cid = lastCid
		}

		// With tokens on, only the clients of a video room act in it, and only
		// for themselves.
		if c.tokens.enabled() && msg.Cmd != "register" && msg.Cmd != "deregister" {
			if own, ok := registrations[rid]; ok {
				if rid == videoRoom {
					cid = own
				}
			} else if rid != "" && c.roomTable.isVideoRoom(rid) {
				c.wsError("Not registered in this room", ws)
				return
			}
		}

		switch msg.Cmd {
		case "register":
			if msg.RoomID == "" || msg.ClientID == "" {
				c.wsError("Invalid register request: missing 'clientid' or 'roomid'", ws)
				return
			}
			if msg.RoomType == "room" && !c.tokens.valid(msg.Token, c.tokens.clientToken(msg.RoomID, msg.ClientID)) {
				c.wsError("Invalid client token", ws)
				return
			}
			if msg.RoomType == "room" && videoRoom != "" {
				c.wsError("Duplicated register request", ws)
				return
			}
			if _, ok := registrations[msg.RoomID]; !ok && len(registrations) >= maxRegistrationsPerConn {
				c.wsError("Too many registrations on one connection", ws)
				return
			}

			if err = c.roomTable.register(msg.RoomID, msg.RoomType, msg.ClientID, msg.ClientType, ws); err != nil {
				c.wsError(err.Error(), ws)
				return
			}
			if old, ok := registrations[msg.RoomID]; ok && old != msg.ClientID {
				c.roomTable.deregister(msg.RoomID, old, ws)
			}
			registrations[msg.RoomID] = msg.ClientID
			if msg.RoomType == "room" {
				videoRoom = msg.RoomID
			}
			lastRid, lastCid = msg.RoomID, msg.ClientID
			c.dash.incrWs()

			c.roomTable.sendNamedOkResponse(lastRid, lastCid, "register")
		case "deregister":
			if msg.RoomID == "" || msg.ClientID == "" {
				c.wsError("Invalid deregister request: missing 'clientid' or 'roomid'", ws)
				return
			}
			if registrations[msg.RoomID] != msg.ClientID {
				if msg.RoomType == "room" {
					c.wsError("Client is not registered", ws)
					return
				}
				continue
			}

			c.roomTable.deregister(msg.RoomID, msg.ClientID, ws)
			delete(registrations, msg.RoomID)
			if videoRoom == msg.RoomID {
				videoRoom = ""
			}
			if lastRid == msg.RoomID {
				lastRid, lastCid = "", ""
			}
		case "touch", "send":
			// These act for a registration of this connection: the named
			// room if the connection registered in it, else the last one.
			own := rid
			if _, ok := registrations[own]; !ok {
				own = lastRid
			}
			if own == "" {
				c.wsError("Client not registered", ws)
				return
			}
			if msg.Cmd == "touch" {
				c.roomTable.touch(own, registrations[own])
				continue
			}
			if msg.Msg == "" {
				c.wsError("Invalid send request: missing 'msg'", ws)
				return
			}
			c.roomTable.send(own, registrations[own], msg.Msg, msg.Persistant == "true")
		case "send-to-other":
			if msg.Msg == "" {
				c.wsError("Invalid send request: missing 'msg'", ws)
				return
			}
			c.roomTable.sendToClient(rid, cid, msg.OtherID, msg.Msg)
		case "broadcast":
			if msg.Msg == "" {
				c.wsError("Invalid send request: missing 'msg'", ws)
				return
			}
			c.roomTable.broadcast(rid, cid, msg.Msg)
		case "list-clients":
			if rid == "" || cid == "" {
				c.wsError("Invalid list-clients request: missing 'clientid' or 'roomid'", ws)
				return
			}
			c.roomTable.listRoomClients(rid, cid, msg.ClientType)
		case "session-update":
			if rid == "" {
				c.wsError("Invalid session update request: missing 'roomid'", ws)
				return
			}
			c.roomTable.sessionUpdate(rid, msg.Msg)
		case "ping":
			if rid == "" || cid == "" {
				c.wsError("Invalid ping request: missing 'clientid' or 'roomid'", ws)
				return
			}
			c.roomTable.pingResponseHandler(rid, cid, msg.ClientType)
		default:
			c.wsError("Invalid message: unexpected 'cmd'", ws)
		}
	}
}

func (c *Collider) httpError(msg string, w http.ResponseWriter) {
	err := errors.New(msg)
	http.Error(w, err.Error(), http.StatusInternalServerError)
	c.dash.onHTTPErr(err)
}

func (c *Collider) httpForbidden(w http.ResponseWriter) {
	err := errors.New("Invalid client token")
	http.Error(w, err.Error(), http.StatusForbidden)
	c.dash.onHTTPErr(err)
}

func (c *Collider) wsError(msg string, ws *websocket.Conn) {
	err := errors.New(msg)
	sendServerErr(ws, msg)
	c.dash.onWsErr(err)
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
