// SPDX-License-Identifier: AGPL-3.0-only

package dlp

import (
	"fmt"
	"math/big"
	"regexp"
	"strings"
	"testing"
)

// withLuhn completes a card number's first digits with its check digit.
func withLuhn(body string) string {
	for d := '0'; d <= '9'; d++ {
		if luhn(body + string(d)) {
			return body + string(d)
		}
	}
	panic("no check digit")
}

// withTCKN completes the first nine digits of an identity number.
func withTCKN(first string) string {
	for a := '0'; a <= '9'; a++ {
		for b := '0'; b <= '9'; b++ {
			if s := first + string(a) + string(b); tckn(s) {
				return s
			}
		}
	}
	panic("no check digits")
}

// ibanOf gives a country's account its check digits (ISO 7064 mod 97-10).
func ibanOf(country, bban string) string {
	var digits strings.Builder
	for _, c := range bban + country + "00" {
		if c >= 'A' && c <= 'Z' {
			fmt.Fprintf(&digits, "%d", c-'A'+10)
		} else {
			digits.WriteRune(c)
		}
	}
	n, _ := new(big.Int).SetString(digits.String(), 10)
	check := 98 - new(big.Int).Mod(n, big.NewInt(97)).Int64()
	return fmt.Sprintf("%s%02d%s", country, check, bban)
}

func grouped(s string) string {
	var parts []string
	for len(s) > 4 {
		parts, s = append(parts, s[:4]), s[4:]
	}
	return strings.Join(append(parts, s), " ")
}

func TestScan(t *testing.T) {
	visa := withLuhn("411111111111111")
	amex := withLuhn("37828224631000")
	id := withTCKN("123456789")
	tr := ibanOf("TR", "0006100519786457841326")
	de := ibanOf("DE", "370400440532013000")
	wrongCheck := visa[:15] + string('0'+(visa[15]-'0'+1)%10)
	key := "-----BEGIN " + "RSA PRIVATE KEY-----"
	aws := "AKIA" + strings.Repeat("Q", 16)
	gh := "ghp" + "_" + strings.Repeat("a1", 18)

	for _, tc := range []struct {
		name, text string
		detector   string
		want       int
	}{
		{"card", "pay with " + visa + " today", Card, 1},
		{"card in groups", "card: " + grouped(visa) + ".", Card, 1},
		{"card with dashes", strings.ReplaceAll(grouped(visa), " ", "-"), Card, 1},
		{"two cards", visa + " and " + amex, Card, 2},
		{"cards one space apart", grouped(visa) + " " + grouped(visa), Card, 2},
		{"wrong check digit", wrongCheck, Card, 0},
		{"repeated digit", "4444444444444444", Card, 0},
		{"inside a longer number", "9" + visa + "9", Card, 0},
		{"phone number", "+90 532 123 45 67", Card, 0},
		{"identity number", "TC: " + id, TCKN, 1},
		{"identity number, wrong check", id[:10] + string('0'+(id[10]-'0'+1)%10), TCKN, 0},
		{"identity number starting with 0", "0" + id[1:], TCKN, 0},
		{"iban", "IBAN " + tr, IBAN, 1},
		{"iban in groups", grouped(tr) + " is mine", IBAN, 1},
		{"iban lower case", strings.ToLower(de), IBAN, 1},
		{"two ibans", tr + ", " + de, IBAN, 2},
		{"iban, wrong check", tr[:2] + "00" + tr[4:], IBAN, 0},
		{"iban too long", tr + "7", IBAN, 0},
		{"iban of an unknown country", ibanOf("ZZ", "123456789012345"), IBAN, 0},
		{"email", "write to ayse@example.com.tr or mert@example.org", Email, 2},
		{"private key", key + "\nMIIE...", Secret, 1},
		{"access keys", aws + " " + gh, Secret, 2},
		{"not a token", "AKIA is a word", Secret, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := Scan(tc.text, Detectors, nil)[tc.detector]; got != tc.want {
				t.Errorf("Scan(%q)[%s] = %d, want %d", tc.text, tc.detector, got, tc.want)
			}
		})
	}
}

func TestScanCounts(t *testing.T) {
	visa := withLuhn("411111111111111")
	text := strings.Repeat(visa+" ", MaxCount+10)
	if got := Scan(text, []string{Card}, nil)[Card]; got != MaxCount {
		t.Errorf("count = %d, want the cap %d", got, MaxCount)
	}
	got := Scan("Project ORION-42 and orion-7", []string{Email}, mustCompile(t, `(?i)orion-\d+`))
	if got[Custom] != 2 || got[Email] != 0 || got.Total() != 2 {
		t.Errorf("custom = %v", got)
	}
	if got := Scan(visa, []string{Email}, nil); len(got) != 0 {
		t.Errorf("only the detectors asked for: %v", got)
	}
}

func mustCompile(t *testing.T, p string) *regexp.Regexp {
	t.Helper()
	re, err := Compile(p)
	if err != nil {
		t.Fatal(err)
	}
	return re
}

func TestCompile(t *testing.T) {
	for _, bad := range []string{"", "(", "a*", strings.Repeat("a", MaxPattern+1), `(?:x|)`} {
		if _, err := Compile(bad); err == nil {
			t.Errorf("Compile(%q) accepted", bad)
		}
	}
	if _, err := Compile(`\bPRJ-[0-9]{4}\b`); err != nil {
		t.Error(err)
	}
}

func FuzzScan(f *testing.F) {
	f.Add("4111 1111 1111 1111 TR00 0000")
	f.Add("-----BEGIN PRIVATE KEY----- 12345678901")
	f.Fuzz(func(t *testing.T, s string) {
		c := Scan(s, Detectors, nil)
		for d, n := range c {
			if n <= 0 || n > MaxCount || (!Known(d) && d != Custom) {
				t.Fatalf("Scan(%q) = %v", s, c)
			}
		}
	})
}
