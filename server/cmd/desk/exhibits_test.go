package main

import (
	"testing"

	"connectrpc.com/connect"
	common "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	gallery "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/gallery/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/gallery/v1/galleryv1connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/portfolio/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/portfolio/v1/portfoliov1connect"
	post "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

// TestExhibits 验证展板分页、文章隐藏投影、关系约束和图库的零焦点。
func TestExhibits(t *testing.T) {
	api := resourceAPI(t)
	ctx, base := t.Context(), api.site.String()+"rpc"
	editor := publishingv1connect.NewEditorialAdminServiceClient(api.browser, base)
	project := portfoliov1connect.NewPortfolioAdminServiceClient(api.browser, base)
	view := portfoliov1connect.NewPortfolioServiceClient(api.anonymous, base, connect.WithHTTPGet())
	artwork := galleryv1connect.NewGalleryAdminServiceClient(api.browser, base)
	pictures := galleryv1connect.NewGalleryServiceClient(api.anonymous, base, connect.WithHTTPGet())
	basePost, err := editor.CreatePost(ctx, writeRequest(&post.CreatePostRequest{
		Mutation: mutation(""), Slug: "related", Draft: &post.PostDraft{SourceMarkdown: testSource("文章", "测试", "正文")},
	}, api.origin, api.csrf))
	requireOK(t, err)
	draft := basePost.Msg.Post.Summary
	for _, slug := range []string{"a-project", "b-project"} {
		_, err := project.CreateProject(ctx, writeRequest(&pb.CreateProjectRequest{
			Mutation: mutation(""), Slug: slug, Spec: &pb.ProjectSpec{
				Details: &pb.ProjectDetails{Name: slug, Status: pb.ProjectStatus_PROJECT_STATUS_ACTIVE}, RelatedPostId: draft.Id,
			},
		}, api.origin, api.csrf))
		requireOK(t, err)
	}
	list, err := view.ListProjects(ctx, connect.NewRequest(&pb.ListProjectsRequest{Page: &common.PageRequest{PageSize: 1}}))
	requireOK(t, err)
	if len(list.Msg.Projects) != 1 || list.Msg.NextPageToken == "" || list.Msg.Projects[0].RelatedPost != nil {
		t.Fatal("项目分页或草稿可见性错误")
	}
	_, err = view.ListProjects(ctx, connect.NewRequest(&pb.ListProjectsRequest{
		Page: &common.PageRequest{PageSize: 1, PageToken: list.Msg.NextPageToken}, Status: pb.ProjectStatus_PROJECT_STATUS_ACTIVE,
	}))
	requireCode(t, err, connect.CodeInvalidArgument)
	published, err := editor.PublishPost(ctx, writeRequest(&post.PublishPostRequest{Id: draft.Id, Mutation: mutation(draft.Etag)}, api.origin, api.csrf))
	requireOK(t, err)
	visible, err := view.GetProject(ctx, connect.NewRequest(&pb.GetProjectRequest{Slug: "a-project"}))
	requireOK(t, err)
	if visible.Msg.Project.GetRelatedPost().GetSlug() != "related" {
		t.Fatal("项目未关联当前活动快照")
	}
	withdrawn, err := editor.UnpublishPost(ctx, writeRequest(&post.UnpublishPostRequest{Id: draft.Id, Mutation: mutation(published.Msg.Post.Etag)}, api.origin, api.csrf))
	requireOK(t, err)
	_, err = editor.DeletePost(ctx, writeRequest(&post.DeletePostRequest{Id: draft.Id, Mutation: mutation(withdrawn.Msg.Post.Etag)}, api.origin, api.csrf))
	requireCode(t, err, connect.CodeFailedPrecondition)
	managed, err := project.GetManagedProject(ctx, connect.NewRequest(&pb.GetManagedProjectRequest{Id: visible.Msg.Project.Id}))
	requireOK(t, err)
	updated, err := project.UpdateProject(ctx, writeRequest(&pb.UpdateProjectRequest{
		Id: managed.Msg.Project.Id, Mutation: mutation(managed.Msg.Project.Etag), Spec: &pb.ProjectSpec{},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"related_post_id", "details.description"}},
	}, api.origin, api.csrf))
	requireOK(t, err)
	if updated.Msg.Project.Spec.Details.Name != "a-project" || updated.Msg.Project.Spec.RelatedPostId != "" {
		t.Fatal("嵌套掩码或解除引用错误")
	}

	var image string
	err = api.db.QueryRow(ctx, `insert into media_assets(id,filename,content_type,source_size,source_sha256,delivered_size,delivered_sha256,
		object_key,staging_key,expires_at,state,created_at) values(gen_random_uuid(),'photo.png','image/png',1,repeat('0',64),1,repeat('0',64),
		'objects/sample','staging/sample',now(),2,now()) returning id::text`).Scan(&image)
	requireOK(t, err)
	zero := uint32(0)
	art, err := artwork.CreateArtwork(ctx, writeRequest(&gallery.CreateArtworkRequest{Mutation: mutation(""),
		Spec: &gallery.ArtworkSpec{ImageAssetId: image, Details: &gallery.ArtworkDetails{ArtistName: "画师甲", FocalX: &zero}},
	}, api.origin, api.csrf))
	requireOK(t, err)
	item, err := pictures.GetArtwork(ctx, connect.NewRequest(&gallery.GetArtworkRequest{Id: art.Msg.Artwork.Id}))
	requireOK(t, err)
	if item.Msg.Artwork.Details.FocalX == nil || item.Msg.Artwork.Details.FocalY != nil || item.Msg.Artwork.Image.Id != image {
		t.Fatal("图库未保留焦点存在性或媒体引用")
	}
}
