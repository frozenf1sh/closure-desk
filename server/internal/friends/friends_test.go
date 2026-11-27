package friends

import (
	"errors"
	"testing"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
)

func TestFriendSpecNormalize(t *testing.T) {
	spec, err := (Spec{
		Details: Details{
			Name: "  m1inato's Blog  ",
			URL:  "https://www.m1inato.studio/",
		},
	}).Normalize()
	if err != nil {
		t.Fatalf("合法友链不应失败：%v", err)
	}
	if spec.Details.Name != "m1inato's Blog" {
		t.Fatalf("名称未裁剪：%q", spec.Details.Name)
	}
	if spec.Details.Tone != "indigo" {
		t.Fatalf("默认色调应为 indigo，实际 %q", spec.Details.Tone)
	}
	if spec.Details.Domain != "m1inato.studio" {
		t.Fatalf("应自动派生主域名 m1inato.studio，实际 %q", spec.Details.Domain)
	}

	if _, err := (Spec{Details: Details{Name: "bad", URL: "javascript:alert(1)"}}).Normalize(); !errors.Is(err, edit.ErrInvalid) {
		t.Fatalf("非法链接应被拒绝，实际 %v", err)
	}
	if _, err := (Spec{Details: Details{Name: "bad", URL: "https://example.com", Tone: "neon"}}).Normalize(); !errors.Is(err, edit.ErrInvalid) {
		t.Fatalf("非法色调应被拒绝，实际 %v", err)
	}
}

func TestOwnerPassSpecNormalize(t *testing.T) {
	spec, err := (OwnerPassSpec{
		Details: OwnerPassDetails{
			Name:    " 冻鱼 ",
			EnName:  " felix ",
			Hobbies: []string{" 架构设计 ", "", "  Cosplay  "},
		},
	}).Normalize()
	if err != nil {
		t.Fatalf("合法站主名片不应失败：%v", err)
	}
	if spec.Details.Tone != "cyan" {
		t.Fatalf("默认色调应为 cyan，实际 %q", spec.Details.Tone)
	}
	if len(spec.Details.Hobbies) != 2 || spec.Details.Hobbies[0] != "架构设计" || spec.Details.Hobbies[1] != "Cosplay" {
		t.Fatalf("爱好标签裁剪异常：%v", spec.Details.Hobbies)
	}
	if _, err := (OwnerPassSpec{Details: OwnerPassDetails{AvatarURL: "ftp://example.com/a.png"}}).Normalize(); !errors.Is(err, edit.ErrInvalid) {
		t.Fatalf("非法外链头像应被拒绝，实际 %v", err)
	}
}
