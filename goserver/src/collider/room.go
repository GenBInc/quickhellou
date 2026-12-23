// Copyright (c) 2014 The WebRTC project authors. All Rights Reserved.
// Use of this source code is governed by a BSD-style license
// that can be found in the LICENSE file in the root of the source
// tree.

package collider

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// maxRoomCapacity caps video rooms; maxAppRoomCapacity caps the widget and
// client board rooms of the console, where every operator and guest joins.
const maxRoomCapacity = 64
const maxAppRoomCapacity = 1024

// monitorTimeout is how long clients of a video room have to answer a ping.
var monitorTimeout = 30 * time.Second

// roomSrvClient posts notifications to the room server. They run in their own
// goroutine, so a slow room server never holds the room table lock.
var roomSrvClient = &http.Client{Timeout: 5 * time.Second}

// All room methods must be called with the room table locked.
type room struct {
	parent   *roomTable
	id       string
	roomType string
	// A mapping from the client ID to the client object.
	clients map[string]*client
	// activeClients holds the clients that answered the current ping cycle.
	activeClients   map[string]bool
	monitorTimer    *time.Timer
	registerTimeout time.Duration
	roomSrvURL      string
}

func newRoom(p *roomTable, id string, roomType string, to time.Duration, rs string) *room {
	return &room{parent: p, id: id, roomType: roomType, clients: make(map[string]*client), activeClients: make(map[string]bool), registerTimeout: to, roomSrvURL: rs}
}

// client returns the client, or creates it if it does not exist and the room is not full.
// A created client is removed after the register timeout unless it registers.
func (rm *room) client(clientID string, clientType string) (*client, error) {
	if c, ok := rm.clients[clientID]; ok {
		return c, nil
	}

	if clientID == "" {
		return nil, errors.New("Missing client id")
	}
	if len(rm.clients) >= rm.capacity() {
		log.Printf("Room %s is full, not adding client %s", rm.id, clientID)
		return nil, errors.New("Max room capacity reached")
	}

	c := newClient(clientID, clientType, nil)
	if rm.parent != nil {
		c.setTimer(time.AfterFunc(rm.registerTimeout, func() {
			rm.parent.removeIfUnregistered(rm.id, c)
		}))
	}
	rm.clients[clientID] = c

	if !rm.isSupport() {
		log.Printf("Added client %s to room %s (%d clients)", clientID, rm.id, len(rm.clients))
	}
	return c, nil
}

// lookup returns the client without creating it.
func (rm *room) lookup(clientID string) *client {
	return rm.clients[clientID]
}

func (rm *room) capacity() int {
	if rm.isRoom() {
		return maxRoomCapacity
	}
	return maxAppRoomCapacity
}

// register binds a client to the ReadWriteCloser.
func (rm *room) register(clientID string, clientType string, rwc io.ReadWriteCloser) error {
	c, err := rm.client(clientID, clientType)
	if err != nil {
		return err
	}
	if err = c.register(rwc); err != nil {
		return err
	}

	if !rm.isSupport() {
		log.Printf("Client %s registered in room %s (%d clients)", clientID, rm.id, len(rm.clients))
	}

	// Sends the queued messages from the other clients of the room.
	if len(rm.clients) > 1 && (rm.isRoom() || rm.isClientBoard()) {
		for _, otherClient := range rm.clients {
			if otherClient != c {
				otherClient.sendQueued(c)
			}
		}
	}

	// if the room is app room, flush client list
	if rm.isApp() || rm.isClientBoard() {
		rm.flushClientList(clientType)
	}
	if rm.isRoom() {
		// The client has not been pinged yet, so it counts as active in the
		// current cycle.
		rm.activeClients[clientID] = true
		rm.startMonitor()
	}
	return nil
}

func (rm *room) touch(srcClientID string) error {
	client := rm.lookup(srcClientID)
	if client == nil || client.rwc == nil {
		return errors.New("Client not registered")
	}

	if len(rm.clients) > 1 && rm.isRoom() {
		for _, otherClient := range rm.clients {
			if otherClient != client {
				otherClient.sendQueued(client)
			}
		}
	}

	return nil
}

// send queues a persistent message from the client. The queue is delivered
// to the next client that registers in, or touches, the room.
func (rm *room) send(srcClientID string, msg string, isMessagePersistant bool) error {
	if (rm.isRoom() || rm.isClientBoard()) && isMessagePersistant {
		src, err := rm.client(srcClientID, "")
		if err != nil {
			return err
		}
		return src.enqueue(msg)
	}
	return nil
}

// sendToClient sends the message to the other client of the room specified by id, or queues the message if the other client has not joined.
func (rm *room) sendToClient(srcClientID string, otherClientID string, msg string) error {
	src, err := rm.client(srcClientID, "")
	if err != nil {
		return err
	}

	other, err := rm.client(otherClientID, "")
	if err != nil {
		return err
	}

	return src.send(other, msg)
}

// respond sends a server message to the client.
func (rm *room) respond(srcClientID string, msg string) error {
	src := rm.lookup(srcClientID)
	if src == nil {
		return errors.New("Unknown client")
	}
	return src.respond(msg)
}

// broadcast sends the message to every other connected client of the room.
func (rm *room) broadcast(clientID string, msg string) error {
	for _, oc := range rm.clients {
		if clientID != oc.id {
			rm.push(oc, msg)
		}
	}
	return nil
}

// remove closes the client connection and removes the client specified by the |clientID|.
func (rm *room) remove(clientID string) {
	c, ok := rm.clients[clientID]
	if !ok {
		return
	}
	c.deregister()
	c.setTimer(nil)
	delete(rm.clients, clientID)
	delete(rm.activeClients, clientID)
	if !rm.isSupport() {
		log.Printf("Removed client %s from room %s (%d clients)", clientID, rm.id, len(rm.clients))
	}
	if rm.isRoom() {
		// Send bye to the room Server.
		rm.notifyRoomServer("/bye/" + url.PathEscape(rm.id) + "/" + url.PathEscape(clientID))
	} else {
		rm.flushClientList(c.clientType)
	}
}

// notifyRoomServer posts to the room server in the background. It is a no-op
// when no room server is configured.
func (rm *room) notifyRoomServer(path string) {
	if rm.roomSrvURL == "" {
		return
	}
	target := rm.roomSrvURL + path
	go func() {
		resp, err := roomSrvClient.Post(target, "text/plain", nil)
		if err != nil {
			log.Printf("Failed to post %s to the room server: %v", path, err)
			return
		}
		resp.Body.Close()
	}()
}

// empty returns true if there is no client in the room.
func (rm *room) empty() bool {
	return len(rm.clients) == 0
}

func (rm *room) wsCount() int {
	count := 0
	for _, c := range rm.clients {
		if c.registered() {
			count++
		}
	}
	return count
}

// isRoom return true if room is a video room
func (rm *room) isRoom() bool {
	return strings.Compare(rm.roomType, "room") == 0
}

// isRoom return true if room is a support room
func (rm *room) isSupport() bool {
	return strings.Compare(rm.id, "support") == 0
}

// isApp return true if room is a widget application
func (rm *room) isApp() bool {
	return strings.Compare(rm.roomType, "app") == 0
}

// isClientBoard return true if room is a client board application
func (rm *room) isClientBoard() bool {
	return strings.Compare(rm.roomType, "client_board") == 0
}

// flushClientList sends the current client list to every connected client.
func (rm *room) flushClientList(clientType string) {
	for _, c := range rm.clients {
		c.respond(rm.getClientListsMsg(c.id, c.clientType))
	}
}

// getClientListsMsg returns message containing list of all other registered client
func (rm *room) getClientListsMsg(cid string, ctype string) string {
	cids := []string{}
	for _, oc := range rm.clients {
		// run when other client than the user, and type is not set or is set but have a different type
		// the user doesn't receive messages about users of the same type, unless the type is not set
		run := oc.id != cid && (ctype == "" || (ctype != "" && strings.Compare(oc.clientType, ctype) != 0))
		if run {
			cids = append(cids, oc.id)
		}
	}
	chunk := map[string]interface{}{"type": "list-clients", "body": cids}
	msg, _ := json.Marshal(chunk)
	return string(msg)
}

func (rm *room) getClientPingMsg() string {
	chunk := map[string]interface{}{"type": "ping"}
	msg, _ := json.Marshal(chunk)
	return string(msg)
}

// push sends the message to the client if it is connected. It is dropped
// otherwise: the client's queue holds messages from the client, not to it.
func (rm *room) push(client *client, msg string) error {
	if client.rwc != nil {
		return sendServerMsg(client.rwc, msg)
	}
	return nil
}

// clears all references to non existant sessions in the pyapp
func (rm *room) sessionUpdate(msg string) {
	msg = strings.Replace(msg, "'", "\"", -1)
	var sessions []string
	_ = json.Unmarshal([]byte(msg), &sessions)
	for _, c := range rm.clients {
		c.removeSessionRefs(sessions)
	}
}

// startMonitor starts the ping cycle of a video room unless it already runs.
// Each cycle pings every connected client; the ones that have not answered
// when the cycle ends are removed from the room.
func (rm *room) startMonitor() {
	if rm.monitorTimer != nil || rm.parent == nil || rm.empty() {
		return
	}
	ping := rm.getClientPingMsg()
	for _, c := range rm.clients {
		c.respond(ping)
	}
	rt := rm.parent
	rm.monitorTimer = time.AfterFunc(monitorTimeout, func() {
		rt.lock.Lock()
		defer rt.lock.Unlock()
		if rt.rooms[rm.id] != rm || rm.monitorTimer == nil {
			return // the room was removed, or the monitor stopped
		}
		rm.monitorTimer = nil
		rm.checkClientReachability()
		if rt.rooms[rm.id] == rm {
			rm.startMonitor()
		}
	})
}

func (rm *room) stopMonitor() {
	if rm.monitorTimer != nil {
		rm.monitorTimer.Stop()
		rm.monitorTimer = nil
	}
}

func (rm *room) respondOnPingRequest(srcID string, clientType string) {
	if rm.lookup(srcID) != nil {
		rm.activeClients[srcID] = true
	}
}

// checkClientReachability removes the connected clients that did not answer
// the last ping, and starts a new cycle. Clients without a connection are
// skipped: their register timeout removes them, or they reconnect.
func (rm *room) checkClientReachability() {
	var unreachable []string
	for id, c := range rm.clients {
		if c.registered() && !rm.activeClients[id] {
			unreachable = append(unreachable, id)
		}
	}
	rm.activeClients = make(map[string]bool)

	for _, id := range unreachable {
		log.Printf("Client %s of room %s did not answer the ping, removing it", id, rm.id)
		rm.parent.removeLocked(rm.id, id)
		chunk := map[string]interface{}{"type": "unreachable_client", "body": id}
		msg, _ := json.Marshal(chunk)
		for _, oc := range rm.clients {
			rm.push(oc, string(msg))
		}
		leave := "/leave/" + url.PathEscape(rm.id) + "/" + url.PathEscape(id)
		if rm.parent.tokens.enabled() {
			leave += "?ct=" + rm.parent.tokens.clientToken(rm.id, id)
		}
		rm.notifyRoomServer(leave)
	}
}
