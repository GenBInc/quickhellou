package collider

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
)

// tokenSigner checks the client tokens the room server hands out on join: an
// HMAC of the room and client id, keyed with COLLIDER_SECRET, which the room
// server shares (see videochat/views/security.py). Every participant of a
// room knows the other participants' ids, so an id alone proves nothing.
//
// Without a secret nothing is checked, as before.
type tokenSigner struct {
	secret []byte
}

func (t tokenSigner) enabled() bool {
	return len(t.secret) > 0
}

func (t tokenSigner) sign(data string) string {
	mac := hmac.New(sha256.New, t.secret)
	mac.Write([]byte(data))
	return hex.EncodeToString(mac.Sum(nil))[:32]
}

// clientToken proves that the caller is client |cid| of video room |rid|.
func (t tokenSigner) clientToken(rid, cid string) string {
	return t.sign("client:" + rid + "/" + cid)
}

// sessionUpdateToken authorizes the room server's session updates of |rid|.
func (t tokenSigner) sessionUpdateToken(rid string) string {
	return t.sign("session-update:" + rid)
}

// valid reports whether |got| equals |want|, or true when checks are off.
func (t tokenSigner) valid(got, want string) bool {
	if !t.enabled() {
		return true
	}
	return hmac.Equal([]byte(got), []byte(want))
}
