// Copyright (c) 2014 The WebRTC project authors. All Rights Reserved.
// Use of this source code is governed by a BSD-style license
// that can be found in the LICENSE file in the root of the source
// tree.

package collider

import (
	"encoding/json"
	"io"
	"time"
)

// writeTimeout bounds every write to a connection. The writes happen while the
// room table is locked, so a client that stops reading must not stall them.
const writeTimeout = 10 * time.Second

// WebSocket message from the client.
type wsClientMsg struct {
	Cmd        string `json:"cmd"`
	RoomID     string `json:"roomid"`
	RoomType   string `json:"roomtype"`
	ClientID   string `json:"clientid"`
	ClientType string `json:"clienttype"`
	OtherID    string `json:"otherid"`
	Msg        string `json:"msg"`
	Persistant string `json:"persistant"`
	// Token is the client token of a video room registration (see tokens.go).
	Token string `json:"token"`
}

// wsServerMsg is a message sent to a client on behalf of another client.
type wsServerMsg struct {
	Msg   string `json:"msg"`
	Error string `json:"error"`
}

// sendServerMsg sends a wsServerMsg composed from |msg| to the connection.
func sendServerMsg(w io.Writer, msg string) error {
	m := wsServerMsg{
		Msg: msg,
	}
	return send(w, m)
}

// sendServerErr sends a wsServerMsg composed from |errMsg| to the connection.
func sendServerErr(w io.Writer, errMsg string) error {
	m := wsServerMsg{
		Error: errMsg,
	}
	return send(w, m)
}

// send writes a generic object as JSON to the writer.
func send(w io.Writer, data interface{}) error {
	if d, ok := w.(interface{ SetWriteDeadline(time.Time) error }); ok {
		d.SetWriteDeadline(time.Now().Add(writeTimeout))
	}
	enc := json.NewEncoder(w)
	if err := enc.Encode(data); err != nil {
		return err
	}
	return nil
}
