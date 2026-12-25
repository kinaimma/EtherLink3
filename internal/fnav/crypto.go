package fnav

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"strings"
)

func hk(secret []byte, salt []byte, info string, n int) []byte {
	k, err := hkdf.Key(sha256.New, secret, salt, info, n)
	if err != nil {
		panic(err)
	}
	return k
}

func gcmSeal(key, iv, pt []byte, aad string) []byte {
	b, _ := aes.NewCipher(key)
	g, _ := cipher.NewGCM(b)
	return g.Seal(nil, iv, pt, []byte(aad))
}

func gcmOpen(key, iv, ct []byte, aad string) ([]byte, error) {
	b, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	g, err := cipher.NewGCM(b)
	if err != nil {
		return nil, err
	}
	return g.Open(nil, iv, ct, []byte(aad))
}

func seqIV(seq uint64) []byte {
	iv := make([]byte, 12)
	binary.BigEndian.PutUint64(iv[4:], seq)
	return iv
}

// NormKey: access keys and backup codes as typed: upper case, 0→O, 1→I, only A–Z 2–9 and '-'
func NormKey(s string) string {
	s = strings.ToUpper(s)
	s = strings.NewReplacer("0", "O", "1", "I").Replace(s)
	var b strings.Builder
	for _, r := range s {
		if (r >= 'A' && r <= 'Z') || (r >= '2' && r <= '9') || r == '-' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// KeyLooksValid: FNU-XXXX-XXXX-XXXX or FNG-XXXX-XXXX-XXXX
func KeyLooksValid(s string) bool {
	k := NormKey(s)
	return len(k) == 18 && (strings.HasPrefix(k, "FNU-") || strings.HasPrefix(k, "FNG-"))
}

// keyPair: the key pair an access key stands for. The key itself is never sent; registration is signed with this.
func keyPair(keyText string) ed25519.PrivateKey {
	return ed25519.NewKeyFromSeed(hk([]byte(NormKey(keyText)), []byte("FrontierNav key v1"), "ed25519", 32))
}

const codeAlpha = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

// NewBackupCode: 20 characters in five groups (about 99 bits)
func NewBackupCode() string {
	b := make([]byte, 20)
	_, _ = rand.Read(b)
	var s strings.Builder
	for i, x := range b {
		if i > 0 && i%4 == 0 {
			s.WriteByte('-')
		}
		s.WriteByte(codeAlpha[int(x)%len(codeAlpha)])
	}
	return s.String()
}

func backupID(code string) string {
	return hex.EncodeToString(hk([]byte(NormKey(code)), []byte("FrontierNav backup v1"), "id", 16))
}

func backupSeal(code string, payload []byte) []byte {
	key := hk([]byte(NormKey(code)), []byte("FrontierNav backup v1"), "wrap", 32)
	iv := make([]byte, 12)
	_, _ = rand.Read(iv)
	return append(iv, gcmSeal(key, iv, payload, "FN1-backup")...)
}

func backupOpen(code string, blob []byte) ([]byte, error) {
	if len(blob) < 12+16 {
		return nil, errors.New("short backup")
	}
	key := hk([]byte(NormKey(code)), []byte("FrontierNav backup v1"), "wrap", 32)
	return gcmOpen(key, blob[:12], blob[12:], "FN1-backup")
}

// sealBox: encrypt to a friend's box key (fleet invites): only they can open it
func sealBox(recipient []byte, pt []byte) ([]byte, error) {
	rpub, err := ecdh.X25519().NewPublicKey(recipient)
	if err != nil {
		return nil, err
	}
	eph, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	shared, err := eph.ECDH(rpub)
	if err != nil {
		return nil, err
	}
	epk := eph.PublicKey().Bytes()
	key := hk(shared, append(append([]byte{}, epk...), recipient...), "FN1 box", 32)
	iv := make([]byte, 12)
	_, _ = rand.Read(iv)
	out := append(append(append([]byte{}, epk...), iv...), gcmSeal(key, iv, pt, "FN1-box")...)
	return out, nil
}

func openBox(priv *ecdh.PrivateKey, box []byte) ([]byte, error) {
	if len(box) < 32+12+16 {
		return nil, errors.New("short box")
	}
	epk, err := ecdh.X25519().NewPublicKey(box[:32])
	if err != nil {
		return nil, err
	}
	shared, err := priv.ECDH(epk)
	if err != nil {
		return nil, err
	}
	mine := priv.PublicKey().Bytes()
	key := hk(shared, append(append([]byte{}, box[:32]...), mine...), "FN1 box", 32)
	return gcmOpen(key, box[32:44], box[44:], "FN1-box")
}
