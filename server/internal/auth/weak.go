package auth

import (
	"slices"
	"strings"
	"unicode/utf8"
)

// What people choose first, and so what anybody guessing tries first. Only
// passwords long enough to be accepted otherwise need to be here.
var common = strings.Fields(`
	password password! password1 password1! password12 password123 password1234 passw0rd passw0rd1 p@ssword p@ssw0rd
	passwort passwort1 motdepasse contraseña contrasena azertyuiop azerty123 hallo123 ciaociao juventus
	iloveyou iloveyou1 ihateyou sunshine sunshine1 princess princess1 football football1 baseball baseball1 basketball
	superman superman1 spiderman starwars pokemon1 whatever trustno1 computer internet letmein1 letmein123 liverpool
	michelle jennifer michael1 charlie1 jordan23 mustang1 dragon123 monkey123 master123 shadow123 lovelove
	welcome1 welcome123 admin123 admin1234 administrator changeme changeme1 default1 guest123 secret123 test1234 testtest
	qwerty12 qwerty123 qwerty1234 qwer1234 1234qwer asdf1234 asdfasdf zxcvbnm1 zaq12wsx 1qazxsw2 qwe123qwe q1w2e3r4 q1w2e3r4t5
	abc12345 abcd1234 abc123456 abc123abc a1234567 a12345678 a123456789 1234567a 12345678a 123456789a aa123456
	11223344 1122334455 12341234 12121212 123123123 123321123 12344321 10203040 69696969 147258369 741852963 789456123
	television livingroom vidaavidaa vidaa123 vidaa1234 vidaatv1 hisense1 hisense12 hisense123 hisensetv smarttv1 samsung1
`)

// Runs along the digits, the alphabet and the keyboard.
var rows = []string{
	"01234567890123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiopasdfghjklzxcvbnm",
	"1qaz2wsx3edc4rfv5tgb6yhn7ujm", "qazwsxedcrfvtgbyhnujm", "1q2w3e4r5t6y7u8i9o0p", "123qweasdzxc",
}

// weak is only asked about a new password. One chosen under an older, milder
// rule keeps working.
func weak(pass string) bool {
	if utf8.RuneCountInString(pass) < PasswordMin {
		return true
	}
	p := strings.ToLower(strings.TrimSpace(pass))
	first, _ := utf8.DecodeRuneInString(p)
	if strings.Trim(p, string(first)) == "" || slices.Contains(common, p) {
		return true
	}
	back := []rune(p)
	slices.Reverse(back)
	return slices.ContainsFunc(rows, func(r string) bool {
		return strings.Contains(r, p) || strings.Contains(r, string(back))
	})
}
