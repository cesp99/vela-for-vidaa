package hisense

import (
	"crypto/md5"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
)

// The login of the set's remote service. It is the one Hisense's own phone app
// performs: a client id that carries a short hash of itself, and a user name and
// password made from the time. It only opens the door to the pairing dialog; the
// four digits on the screen are what authorise us. The constants are published by the
// open source pyvidaa project (https://github.com/warrenrees/pyvidaa, MIT).
const (
	idPattern    = "38D65DC30F45109A369A86FCE866A85B"
	saltModern   = "h!i@s#$v%i^d&a*a"
	saltStandard = "h*i&s%e!r^v0i1c9"
	timeMask     = 0x569814772b03a968
	brand        = "his"
)

// modernFrom is the transport_protocol from which sets want the modern login.
const modernFrom = 3290

func md5Upper(s string) string {
	sum := md5.Sum([]byte(s))
	return strings.ToUpper(hex.EncodeToString(sum[:]))
}

// newIdentity makes the MAC-shaped name this remote goes by. The phone app makes
// its own up too; it is not a hardware address and says nothing about this machine.
func newIdentity() (string, error) {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[0] = b[0]&^1 | 2 // locally administered, unicast
	return fmt.Sprintf("%02x:%02x:%02x:%02x:%02x:%02x", b[0], b[1], b[2], b[3], b[4], b[5]), nil
}

func clientID(identity string) string {
	return identity + "$" + brand + "$" + md5Upper(idPattern + "$" + identity)[:6] + "_vidaacommon_001"
}

// firstLogin is the user name and password used before there are any tokens. The
// user name stays with the pairing; later the password is a token instead.
func firstLogin(modern bool, unix int64) (user, pass string) {
	t := strconv.FormatInt(unix, 10)
	sum := 0
	for _, c := range t {
		sum += int(c - '0')
	}
	salt := saltStandard
	user = brand + "$" + t
	if modern {
		salt = saltModern
		user = brand + "$" + strconv.FormatInt(unix^timeMask, 10)
	}
	inner := md5Upper(brand + strconv.Itoa(sum%10) + salt)[:6]
	return user, md5Upper(t + "$" + inner)
}
