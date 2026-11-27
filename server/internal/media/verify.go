package media

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"os"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	_ "golang.org/x/image/webp"
)

const (
	maxImageSize = 16 << 20
	maxAudioSize = 64 << 20
	maxSVGSize   = 512 << 10
	maxPixels    = 20_000_000
)

var errBytes = errors.New("文件字节与声明或格式要求不符")

type format struct {
	MIME, decoder string
	Limit         int64
}

var formats = map[string]format{
	".jpeg": {"image/jpeg", "jpeg", maxImageSize},
	".jpg":  {"image/jpeg", "jpeg", maxImageSize},
	".png":  {"image/png", "png", maxImageSize},
	".webp": {"image/webp", "webp", maxImageSize},
	".svg":  {"image/svg+xml", "svg", maxSVGSize},
	".wav":  {"audio/wav", "wav", maxAudioSize},
}

// validateSpec 限定上传文件名、后缀、内容类型、字节上限与 SHA-256。
func validateSpec(spec Spec) (Spec, error) {
	if !utf8.ValidString(spec.Filename) || len(spec.Filename) > 255 || strings.ContainsAny(spec.Filename, "/\\") ||
		strings.IndexFunc(spec.Filename, unicode.IsControl) != -1 {
		return Spec{}, fmt.Errorf("%w：文件名无效", ErrInvalid)
	}
	f, ok := formats[strings.ToLower(path.Ext(spec.Filename))]
	if !ok || spec.ContentType != f.MIME || spec.Size < 1 || spec.Size > f.Limit {
		return Spec{}, fmt.Errorf("%w：后缀、类型或文件大小超出支持范围", ErrInvalid)
	}
	digest, err := hex.DecodeString(spec.SHA256)
	if err != nil || len(digest) != sha256.Size {
		return Spec{}, fmt.Errorf("%w：需要十六进制 SHA-256", ErrInvalid)
	}
	spec.SHA256 = hex.EncodeToString(digest)
	return spec, nil
}

// verifyFile 完整解码位图，检查 PCM WAV 结构，或用允许列表重新编码 SVG。
func verifyFile(file *os.File, spec Spec) (Candidate, error) {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return Candidate{}, err
	}
	result := Candidate{Size: spec.Size, SHA256: spec.SHA256}
	switch f := formats[strings.ToLower(path.Ext(spec.Filename))]; f.decoder {
	case "svg":
		clean, err := sanitizeSVG(file)
		if err != nil {
			return Candidate{}, err
		}
		if err := file.Truncate(0); err != nil {
			return Candidate{}, err
		}
		if _, err := file.WriteAt(clean, 0); err != nil {
			return Candidate{}, err
		}
		digest := sha256.Sum256(clean)
		result.Size, result.SHA256 = int64(len(clean)), hex.EncodeToString(digest[:])
	case "wav":
		if err := checkWAV(file, spec.Size); err != nil {
			return Candidate{}, err
		}
	default:
		config, decoded, err := image.DecodeConfig(file)
		if err != nil || decoded != f.decoder || config.Width < 1 || config.Height < 1 ||
			config.Width > maxPixels/config.Height {
			return Candidate{}, errBytes
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return Candidate{}, err
		}
		if _, _, err := image.Decode(file); err != nil {
			return Candidate{}, errBytes
		}
	}
	_, err := file.Seek(0, io.SeekStart)
	return result, err
}

// checkWAV 校验整个 RIFF 容器及 PCM 格式和数据区的关系。
func checkWAV(r io.ReadSeeker, size int64) error {
	var header [12]byte
	if _, err := io.ReadFull(r, header[:]); err != nil || string(header[:4]) != "RIFF" ||
		string(header[8:]) != "WAVE" || int64(binary.LittleEndian.Uint32(header[4:8]))+8 != size {
		return errBytes
	}
	var block uint32
	var hasData bool
	for pos := int64(12); pos < size; {
		var chunk [8]byte
		if _, err := io.ReadFull(r, chunk[:]); err != nil {
			return errBytes
		}
		length := int64(binary.LittleEndian.Uint32(chunk[4:]))
		pos += 8 + length + length%2
		if pos > size {
			return errBytes
		}
		switch string(chunk[:4]) {
		case "fmt ":
			var info [16]byte
			if block != 0 || length < 16 {
				return errBytes
			}
			if _, err := io.ReadFull(r, info[:]); err != nil {
				return errBytes
			}
			channels := uint32(binary.LittleEndian.Uint16(info[2:]))
			hertz := binary.LittleEndian.Uint32(info[4:])
			bits := uint32(binary.LittleEndian.Uint16(info[14:]))
			block = uint32(binary.LittleEndian.Uint16(info[12:]))
			if binary.LittleEndian.Uint16(info[:]) != 1 || channels < 1 || channels > 8 || hertz < 1 || hertz > 192000 ||
				(bits != 8 && bits != 16 && bits != 24 && bits != 32) || block != channels*bits/8 ||
				binary.LittleEndian.Uint32(info[8:]) != block*hertz {
				return errBytes
			}
		case "data":
			if hasData || block == 0 || length == 0 || length%int64(block) != 0 {
				return errBytes
			}
			hasData = true
		}
		if _, err := r.Seek(pos, io.SeekStart); err != nil {
			return err
		}
	}
	if !hasData {
		return errBytes
	}
	return nil
}

const svgNS = "http://www.w3.org/2000/svg"

var (
	svgNumber = regexp.MustCompile(`^[+0-9eE., \t\r\n-]+%?$`)
	svgPath   = regexp.MustCompile(`^[MmZzLlHhVvCcSsQqTtAa0-9eE+., \t\r\n-]+$`)
	svgPaint  = regexp.MustCompile(`^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,24})$`)
	svgID     = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_\-]{0,63}$`)
)

// sanitizeSVG 将基础矢量形状重新编码，禁止 CSS、外部引用、脚本和外来命名空间。
func sanitizeSVG(r io.Reader) ([]byte, error) {
	var out bytes.Buffer
	d := xml.NewDecoder(r)
	e := xml.NewEncoder(&out)
	var stack []string
	root := false
	for {
		token, err := d.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, errBytes
		}
		switch item := token.(type) {
		case xml.StartElement:
			if len(stack) > 24 || item.Name.Space != svgNS || (len(stack) == 0 && (root || item.Name.Local != "svg")) {
				return nil, errBytes
			}
			switch item.Name.Local {
			case "svg":
				if len(stack) != 0 {
					return nil, errBytes
				}
				root = true
			case "g", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "title", "desc":
				if parent := stack[len(stack)-1]; parent != "g" && parent != "svg" {
					return nil, errBytes
				}
			default:
				return nil, errBytes
			}
			item.Name.Space = ""
			seen := map[string]bool{}
			for _, attr := range item.Attr {
				if attr.Name.Space != "" || seen[attr.Name.Local] || !safeSVGAttr(item.Name.Local, attr) {
					return nil, errBytes
				}
				seen[attr.Name.Local] = true
			}
			if err := e.EncodeToken(item); err != nil {
				return nil, errBytes
			}
			stack = append(stack, item.Name.Local)
		case xml.EndElement:
			stack = stack[:len(stack)-1]
			item.Name.Space = ""
			if err := e.EncodeToken(item); err != nil {
				return nil, errBytes
			}
		case xml.CharData:
			if len(stack) == 0 || (stack[len(stack)-1] != "title" && stack[len(stack)-1] != "desc") {
				if strings.TrimSpace(string(item)) != "" {
					return nil, errBytes
				}
				continue
			}
			if err := e.EncodeToken(item); err != nil {
				return nil, errBytes
			}
		case xml.Comment:
			// 注释不参与交付。
		default:
			return nil, errBytes
		}
	}
	if !root || len(stack) != 0 || e.Flush() != nil {
		return nil, errBytes
	}
	return out.Bytes(), nil
}

// safeSVGAttr 只接受绘图数值、简单颜色和无链接的可访问性字段。
func safeSVGAttr(element string, attribute xml.Attr) bool {
	value := attribute.Value
	switch attribute.Name.Local {
	case "xmlns":
		return element == "svg" && value == svgNS
	case "viewBox":
		return element == "svg" && svgNumber.MatchString(value)
	case "fill", "stroke":
		return svgPaint.MatchString(value)
	case "d":
		return element == "path" && svgPath.MatchString(value)
	case "width", "height", "x", "x1", "x2", "y", "y1", "y2", "rx", "ry", "cx", "cy", "r", "points",
		"opacity", "fill-opacity", "stroke-opacity", "stroke-width":
		return svgNumber.MatchString(value)
	case "id", "aria-labelledby":
		return svgID.MatchString(value)
	case "role":
		return value == "img"
	default:
		return false
	}
}
