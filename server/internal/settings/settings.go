// Package settings 定义具有独立版本的站点单例聚合。
package settings

import (
	"context"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
)

// Value 是单例的业务值和并发版本。
type Value[T any] struct {
	Data    T
	Version int64
}

// Store 提供单例的读取和原子替换接口。
type Store[T any] interface {
	Get(context.Context) (Value[T], error)
	Change(context.Context, edit.Command, func(T) (T, error)) (Value[T], error)
}
