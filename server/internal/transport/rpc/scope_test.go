package rpc

import (
	"testing"

	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1/mediav1connect"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1/sitev1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
)

func TestScopeForProcedure(t *testing.T) {
	cases := []struct {
		proc     string
		readOnly bool
		want     string
	}{
		{publishingv1connect.EditorialAdminServiceListEditorialPostsProcedure, true, auth.ScopePublishingRead},
		{publishingv1connect.EditorialAdminServiceCreatePostProcedure, false, auth.ScopePublishingWrite},
		{publishingv1connect.EditorialAdminServicePublishPostProcedure, false, auth.ScopePublishingWrite},
		{publishingv1connect.EditorialAdminServiceDeletePostProcedure, false, auth.ScopePublishingDelete},
		{mediav1connect.MediaAdminServiceListAssetsProcedure, true, auth.ScopeMediaRead},
		{mediav1connect.MediaAdminServiceBeginUploadProcedure, false, auth.ScopeMediaWrite},
		{mediav1connect.MediaAdminServiceDeleteAssetProcedure, false, auth.ScopeMediaDelete},
		{sitev1connect.SiteAdminServiceUpdateProfileProcedure, false, auth.ScopeSiteWrite},
	}
	for _, tc := range cases {
		if got := scopeForProcedure(tc.proc, tc.readOnly); got != tc.want {
			t.Errorf("scopeForProcedure(%q, %v) = %q, want %q", tc.proc, tc.readOnly, got, tc.want)
		}
	}
}
