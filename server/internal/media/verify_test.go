package media

import (
	"bytes"
	"encoding/binary"
	"errors"
	"testing"
)

// TestCheckPCM 验证 WAV 容器拒绝数据块截断以及有头无采样的文件。
func TestCheckPCM(t *testing.T) {
	// 单声道、8 kHz、16 位 PCM，每帧两个字节。
	data := []byte{
		'R', 'I', 'F', 'F', 38, 0, 0, 0, 'W', 'A', 'V', 'E',
		'f', 'm', 't', ' ', 16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0,
		0x80, 0x3e, 0, 0, 2, 0, 16, 0, 'd', 'a', 't', 'a', 2, 0, 0, 0, 0, 0,
	}
	if err := checkWAV(bytes.NewReader(data), int64(len(data))); err != nil {
		t.Fatal(err)
	}
	for _, claimed := range []uint32{0, 1, 4} {
		broken := bytes.Clone(data)
		binary.LittleEndian.PutUint32(broken[40:44], claimed)
		if err := checkWAV(bytes.NewReader(broken), int64(len(broken))); !errors.Is(err, errBytes) {
			t.Errorf("不合规的数据区长度 %d 通过验证：%v", claimed, err)
		}
	}
}
