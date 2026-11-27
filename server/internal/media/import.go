package media

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// InspectImport 在私有临时文件中验证旧站附件，并返回原始文件的声明和摘要。
func InspectImport(name string, source io.ReadSeeker) (Spec, error) {
	f, ok := formats[strings.ToLower(path.Ext(name))]
	if !ok || !strings.HasPrefix(f.MIME, "image/") {
		return Spec{}, fmt.Errorf("%w：导入附件需使用支持的图片格式", ErrInvalid)
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return Spec{}, err
	}
	temp, err := os.CreateTemp("", "closure-desk-import-*")
	if err != nil {
		return Spec{}, err
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(temp, hash), io.LimitReader(source, f.Limit+1))
	if err != nil {
		return Spec{}, err
	}
	spec, err := validateSpec(Spec{Filename: name, ContentType: f.MIME, Size: size, SHA256: hex.EncodeToString(hash.Sum(nil))})
	if err != nil {
		return Spec{}, err
	}
	if _, err := verifyFile(temp, spec); err != nil {
		return Spec{}, err
	}
	return spec, nil
}

// Import 将旧站的图片经过相同暂存与校验流程导入，断点重跑使用同一来源和摘要。
func (s *Service) Import(ctx context.Context, naturalKey string, spec Spec, source io.ReadSeeker) (Asset, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	const actor = "desk:import-content"
	input := "closuredesk:asset-import:" + naturalKey + ":" + spec.SHA256
	for range 32 {
		req := uuid.NewSHA1(uuid.NameSpaceURL, []byte(input)).String()
		intent, err := s.begin(ctx, Edit{Actor: actor, RequestID: req}, spec)
		if err != nil {
			return Asset{}, err
		}
		asset, err := s.Get(ctx, intent.ID)
		if errors.Is(err, ErrNotFound) || (err == nil &&
			(asset.State == Rejected || asset.State == Expired || (asset.State == Pending && !time.Now().Before(asset.Deadline)))) {
			input += ":" + intent.ID
			continue
		}
		if err != nil || asset.State == Ready {
			return asset, err
		}
		if _, err := source.Seek(0, io.SeekStart); err != nil {
			return Asset{}, err
		}
		if err := s.objects.Put(ctx, asset.StagingKey, asset.ContentType, source, asset.Size); err != nil {
			return Asset{}, unavailable(err)
		}
		done := uuid.NewSHA1(uuid.NameSpaceURL, []byte(req+":complete")).String()
		asset, err = s.Complete(ctx, Edit{Actor: actor, RequestID: done, ID: asset.ID, Etag: strconv.FormatInt(asset.Version, 10)})
		if err == nil && asset.State != Ready {
			return Asset{}, errBytes
		}
		return asset, err
	}
	return Asset{}, fmt.Errorf("%w：导入记录已多次过期或删除", ErrPrecondition)
}
