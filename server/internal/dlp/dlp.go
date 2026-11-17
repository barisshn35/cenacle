// SPDX-License-Identifier: AGPL-3.0-only

// Package dlp finds sensitive data in text (data loss prevention, ADR 0059):
// payment card numbers, IBANs, Turkish identity numbers, e-mail addresses,
// secrets and patterns a workspace's admins write. It counts what it finds
// and never keeps or returns the text it matched.
package dlp

import (
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"
)

// The detectors.
const (
	Card   = "card"
	IBAN   = "iban"
	TCKN   = "tckn"
	Email  = "email"
	Secret = "secret"
	// Custom is the key of a rule's own pattern in Counts.
	Custom = "custom"
)

// Detectors are the built-in detectors.
var Detectors = []string{Card, IBAN, TCKN, Email, Secret}

// Known reports whether name is a built-in detector.
func Known(name string) bool {
	for _, d := range Detectors {
		if d == name {
			return true
		}
	}
	return false
}

// Describe names what a detector finds, for people.
func Describe(detector string) string {
	switch detector {
	case Card:
		return "a payment card number"
	case IBAN:
		return "an IBAN"
	case TCKN:
		return "a Turkish identity number"
	case Email:
		return "an e-mail address"
	case Secret:
		return "a password, key or access token"
	}
	return "text the workspace protects"
}

// MaxCount is where counting stops: a rule asks for at most this many.
const MaxCount = 1000

var (
	cardRE  = regexp.MustCompile(`(?:^|[^0-9])((?:[0-9][ -]?){12,18}[0-9])(?:$|[^0-9])`)
	ibanRE  = regexp.MustCompile(`(?i)(?:^|[^A-Z0-9])([A-Z]{2}[0-9]{2}(?: ?[A-Z0-9]){11,32})`)
	tcknRE  = regexp.MustCompile(`(?:^|[^0-9])([1-9][0-9]{10})(?:$|[^0-9])`)
	emailRE = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`)
	// Private keys and the access tokens of common services, by the shape
	// their issuers give them.
	secretREs = []*regexp.Regexp{
		regexp.MustCompile(`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----`),
		regexp.MustCompile(`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`),
		regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{36}\b`),
		regexp.MustCompile(`\bgithub_pat_[A-Za-z0-9_]{50,}\b`),
		regexp.MustCompile(`\bglpat-[A-Za-z0-9_-]{20,}\b`),
		regexp.MustCompile(`\bxox[abposr]-[A-Za-z0-9-]{10,}\b`),
		regexp.MustCompile(`\bAIza[0-9A-Za-z_-]{35}\b`),
		regexp.MustCompile(`\b[sr]k_live_[0-9A-Za-z]{20,}\b`),
	}
)

// Counts says how many of each detector's finds a text holds (up to MaxCount
// each); detectors that find nothing are left out.
type Counts map[string]int

// Total is the number of finds.
func (c Counts) Total() int {
	n := 0
	for _, v := range c {
		n += v
	}
	return n
}

// Scan counts the finds of detectors and of a custom pattern (nil: none) in text.
func Scan(text string, detectors []string, custom *regexp.Regexp) Counts {
	out := Counts{}
	for _, d := range detectors {
		if n := count(d, text); n > 0 {
			out[d] = n
		}
	}
	if custom != nil {
		if n := len(custom.FindAllStringIndex(text, MaxCount)); n > 0 {
			out[Custom] = n
		}
	}
	return out
}

func count(detector, text string) int {
	switch detector {
	case Card:
		return countValid(cardRE, text, func(s string) bool { return luhn(digitsOf(s)) })
	case IBAN:
		return countIBANs(text)
	case TCKN:
		return countValid(tcknRE, text, tckn)
	case Email:
		return len(emailRE.FindAllStringIndex(text, MaxCount))
	case Secret:
		n := 0
		for _, re := range secretREs {
			n += len(re.FindAllStringIndex(text, MaxCount))
		}
		return min(n, MaxCount)
	}
	return 0
}

// countValid counts the first groups of re's matches that valid accepts. The
// expressions take the character before and after a number to bound it, so
// matching goes on from the end of the number itself: two numbers one
// character apart are both found.
func countValid(re *regexp.Regexp, text string, valid func(string) bool) int {
	n := 0
	for start := 0; start < len(text) && n < MaxCount; {
		m := re.FindStringSubmatchIndex(text[start:])
		if m == nil {
			break
		}
		if valid(text[start+m[2] : start+m[3]]) {
			n++
		}
		start += m[3]
	}
	return n
}

func digitsOf(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, s)
}

// luhn checks a card number: 13 to 19 digits, a card network's first digit,
// not one digit repeated, and the Luhn check digit.
func luhn(d string) bool {
	if len(d) < 13 || len(d) > 19 || d[0] < '2' || d[0] > '6' || strings.Count(d, d[:1]) == len(d) {
		return false
	}
	sum := 0
	for i := range len(d) {
		v := int(d[len(d)-1-i] - '0')
		if i%2 == 1 {
			v *= 2
			if v > 9 {
				v -= 9
			}
		}
		sum += v
	}
	return sum%10 == 0
}

// tckn checks a Turkish identity number's two check digits.
func tckn(s string) bool {
	d := make([]int, 11)
	for i := range 11 {
		d[i] = int(s[i] - '0')
	}
	odd := d[0] + d[2] + d[4] + d[6] + d[8]
	even := d[1] + d[3] + d[5] + d[7]
	if ((odd*7-even)%10+10)%10 != d[9] {
		return false
	}
	sum := 0
	for _, v := range d[:10] {
		sum += v
	}
	return sum%10 == d[10]
}

// ibanLengths is the length of each country's IBANs (ISO 13616 registry).
var ibanLengths = map[string]int{
	"AD": 24, "AE": 23, "AL": 28, "AT": 20, "AZ": 28, "BA": 20, "BE": 16, "BG": 22, "BH": 22, "BR": 29,
	"BY": 28, "CH": 21, "CR": 22, "CY": 28, "CZ": 24, "DE": 22, "DK": 18, "DO": 28, "EE": 20, "EG": 29,
	"ES": 24, "FI": 18, "FO": 18, "FR": 27, "GB": 22, "GE": 22, "GI": 23, "GL": 18, "GR": 27, "GT": 28,
	"HR": 21, "HU": 28, "IE": 22, "IL": 23, "IQ": 23, "IS": 26, "IT": 27, "JO": 30, "KW": 30, "KZ": 20,
	"LB": 28, "LC": 32, "LI": 21, "LT": 20, "LU": 20, "LV": 21, "MC": 27, "MD": 24, "ME": 22, "MK": 19,
	"MR": 27, "MT": 31, "MU": 30, "NL": 18, "NO": 15, "PK": 24, "PL": 28, "PS": 29, "PT": 25, "QA": 29,
	"RO": 24, "RS": 22, "SA": 24, "SC": 31, "SE": 24, "SI": 19, "SK": 24, "SM": 27, "ST": 25, "SV": 28,
	"TL": 23, "TN": 24, "TR": 26, "UA": 29, "VA": 22, "VG": 24, "XK": 20,
}

// countIBANs counts IBANs: a country's length (written in groups or not)
// and the ISO 7064 check (mod 97). What follows an IBAN in the text does not
// count to it, so only its country's length is taken.
func countIBANs(text string) int {
	n := 0
	for start := 0; start < len(text) && n < MaxCount; {
		m := ibanRE.FindStringSubmatchIndex(text[start:])
		if m == nil {
			break
		}
		cand := strings.ToUpper(text[start+m[2] : start+m[3]])
		end := start + m[3]
		if want, ok := ibanLengths[cand[:2]]; ok {
			compact, used := takeCompact(cand, want)
			if compact != "" && mod97(compact) {
				n++
				end = start + m[2] + used
			}
		}
		start = end
	}
	return n
}

// takeCompact takes the first want letters and digits of s (spaces between
// them skipped), and says how many bytes of s they took; "" when s has fewer.
func takeCompact(s string, want int) (string, int) {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == ' ' {
			continue
		}
		b.WriteByte(s[i])
		if b.Len() == want {
			// The IBAN ends here: the next character may not continue it.
			if i+1 < len(s) && s[i+1] != ' ' {
				return "", 0
			}
			return b.String(), i + 1
		}
	}
	return "", 0
}

func mod97(iban string) bool {
	r := 0
	for _, c := range iban[4:] + iban[:4] {
		switch {
		case c >= '0' && c <= '9':
			r = (r*10 + int(c-'0')) % 97
		case c >= 'A' && c <= 'Z':
			r = (r*100 + int(c-'A') + 10) % 97
		default:
			return false
		}
	}
	return r == 1
}

// MaxPattern is the longest custom pattern.
const MaxPattern = 500

// ErrPattern is a custom pattern that cannot be used.
var ErrPattern = errors.New("the pattern is not a valid regular expression (RE2), longer than 500 characters or matches empty text")

// Compile checks a custom pattern (RE2 syntax: no backtracking, matching
// time grows with the text alone) and compiles it.
func Compile(pattern string) (*regexp.Regexp, error) {
	if pattern == "" || utf8.RuneCountInString(pattern) > MaxPattern {
		return nil, ErrPattern
	}
	re, err := regexp.Compile(pattern)
	if err != nil || re.MatchString("") {
		return nil, ErrPattern
	}
	return re, nil
}
