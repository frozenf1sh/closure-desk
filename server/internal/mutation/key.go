// Package mutation 定义逻辑写入的身份和规范化参数摘要。
package mutation

import (
	"crypto/sha256"
	"encoding/json"
)

// Key 在可信写入者与具体命令的范围内标识一次逻辑写入。
type Key struct {
	Actor, Operation, RequestID string
	Digest                      [32]byte
}

// NewKey 对规范化后的业务参数计算回执摘要。
func NewKey(actor, operation, requestID string, params any) (Key, error) {
	payload, err := json.Marshal(params)
	if err != nil {
		return Key{}, err
	}
	return Key{actor, operation, requestID, sha256.Sum256(payload)}, nil
}
