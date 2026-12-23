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
	"net/url"
	"sync"
	"time"
)

var errNoRoom = errors.New("Room does not exist")

// A thread-safe map of rooms. Every access to a room or its clients, timer
// callbacks included, happens with |lock| held.
type roomTable struct {
	lock            sync.Mutex
	rooms           map[string]*room
	registerTimeout time.Duration
	roomSrvURL      string
	tokens          tokenSigner
}

// isVideoRoom reports whether |rid| is an existing video room.
func (rt *roomTable) isVideoRoom(rid string) bool {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.rooms[rid]
	return r != nil && r.isRoom()
}

func newRoomTable(to time.Duration, rs string) *roomTable {
	return &roomTable{rooms: make(map[string]*room), registerTimeout: to, roomSrvURL: rs}
}

// roomLocked gets or creates a video room. The caller holds the lock.
func (rt *roomTable) roomLocked(id string) *room {
	return rt.roomLockedTyped(id, "room")
}

// roomLockedTyped gets or creates the room. The caller holds the lock.
func (rt *roomTable) roomLockedTyped(id string, roomType string) *room {
	if r, ok := rt.rooms[id]; ok {
		return r
	}
	rt.rooms[id] = newRoom(rt, id, roomType, rt.registerTimeout, rt.roomSrvURL)
	log.Printf("Created room %s of type %s", id, roomType)

	return rt.rooms[id]
}

// remove removes the client. If the room becomes empty, it also removes the room.
func (rt *roomTable) remove(rid string, cid string) {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	rt.removeLocked(rid, cid)
}

// removeLocked removes the client without acquiring the lock. Used when the caller already acquired the lock.
func (rt *roomTable) removeLocked(rid string, cid string) {
	r := rt.rooms[rid]
	if r == nil {
		return
	}
	r.remove(cid)
	rt.removeIfEmptyLocked(r)
}

func (rt *roomTable) removeIfEmptyLocked(r *room) {
	if !r.empty() || rt.rooms[r.id] != r {
		return
	}
	r.stopMonitor()
	delete(rt.rooms, r.id)
	r.notifyRoomServer("/removeRoom/" + url.PathEscape(r.id))
	if !r.isSupport() {
		log.Printf("Removed room %s", r.id)
	}
}

func (rt *roomTable) touch(rid string, srcID string) error {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.rooms[rid]
	if r == nil {
		return errNoRoom
	}
	return r.touch(srcID)
}

// send queues the message in the room. A video room is created if it does not
// exist, so that a message can wait for the client it is meant for.
func (rt *roomTable) send(rid string, srcID string, msg string, isMessagePersistant bool) error {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.roomLocked(rid)
	err := r.send(srcID, msg, isMessagePersistant)
	rt.removeIfEmptyLocked(r)
	return err
}

// sendToClient forwards the message to the other client of the room, or queues it if that client is not connected.
func (rt *roomTable) sendToClient(rid string, srcID string, otherID string, msg string) error {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.rooms[rid]
	if r == nil {
		return errNoRoom
	}
	return r.sendToClient(srcID, otherID, msg)
}

func (rt *roomTable) broadcast(rid string, srcID string, body string) error {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.rooms[rid]
	if r == nil {
		return errNoRoom
	}

	chunk := map[string]interface{}{"type": "broadcast", "body": body}
	msg, _ := json.Marshal(chunk)

	return r.broadcast(srcID, string(msg))
}

func (rt *roomTable) sessionUpdate(rid string, msg string) {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	if r := rt.rooms[rid]; r != nil {
		r.sessionUpdate(msg)
	}
}

func (rt *roomTable) pingResponseHandler(rid string, srcID string, clientType string) {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	if r := rt.rooms[rid]; r != nil {
		r.respondOnPingRequest(srcID, clientType)
	}
}

// listRoomClients sends the ids of the other clients of the room to the client.
func (rt *roomTable) listRoomClients(rid string, srcID string, clientType string) error {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.rooms[rid]
	if r == nil {
		return errNoRoom
	}

	cids := []string{}
	for _, oc := range r.clients {
		var isType bool
		if oc.clientType == "" {
			isType = oc.id != srcID
		} else {
			isType = oc.id != srcID && oc.clientType == clientType
		}
		if isType {
			cids = append(cids, oc.id)
		}
	}

	chunk := map[string]interface{}{"type": "list-clients", "body": cids}
	msg, _ := json.Marshal(chunk)
	return r.respond(srcID, string(msg))
}

func (rt *roomTable) sendNamedOkResponse(rid string, cid string, name string) error {
	chunk := map[string]interface{}{"name": name, "status": "ok"}
	msg, _ := json.Marshal(chunk)

	return rt.sendResponse(rid, cid, string(msg))
}

func (rt *roomTable) sendResponse(rid string, cid string, body string) error {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.rooms[rid]
	if r == nil {
		return errNoRoom
	}

	chunk := map[string]interface{}{"type": "response", "body": body}
	msg, _ := json.Marshal(chunk)
	return r.respond(cid, string(msg))
}

// register forwards the register request to the room. If the room does not exist, it will create one.
func (rt *roomTable) register(rid string, rtype string, cid string, ctype string, rwc io.ReadWriteCloser) error {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	if r := rt.rooms[rid]; r != nil && r.roomType != rtype {
		// Joining a video room as another room type would skip its token check.
		return errors.New("Room type mismatch")
	}
	r := rt.roomLockedTyped(rid, rtype)
	err := r.register(cid, ctype, rwc)
	rt.removeIfEmptyLocked(r)
	return err
}

// deregister clears the client's websocket registration, if |rwc| is still
// the client's connection: a client that reconnected keeps its new one.
// We keep the client around until after a timeout, so that users roaming between networks can seamlessly reconnect.
func (rt *roomTable) deregister(rid string, cid string, rwc io.ReadWriteCloser) {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.rooms[rid]
	if r == nil {
		return
	}
	c := r.clients[cid]
	if c == nil || c.rwc == nil || c.rwc != rwc {
		return
	}
	c.deregister()
	c.setTimer(time.AfterFunc(rt.registerTimeout, func() {
		rt.removeIfUnregistered(rid, c)
	}))
	if !r.isSupport() {
		log.Printf("Deregistered client %s from room %s", c.id, rid)
	}
}

// removeIfUnregistered removes the client if it has not registered.
func (rt *roomTable) removeIfUnregistered(rid string, c *client) {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	r := rt.rooms[rid]
	if r == nil || c != r.clients[c.id] || c.registered() {
		return
	}
	if !r.isSupport() {
		log.Printf("Removing client %s from room %s due to timeout", c.id, rid)
	}
	rt.removeLocked(rid, c.id)
}

func (rt *roomTable) wsCount() int {
	rt.lock.Lock()
	defer rt.lock.Unlock()

	count := 0
	for _, r := range rt.rooms {
		count = count + r.wsCount()
	}
	return count
}
