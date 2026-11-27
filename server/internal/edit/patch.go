package edit

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
)

// Patch 只保存掩码声明的叶字段，可直接纳入请求摘要。
type Patch[T any] struct {
	Values map[string]json.RawMessage
}

// Select 校验掩码和路径层级，忽略未被选中的输入字段。
func Select[T any](input T, fields []string) (Patch[T], error) {
	if len(fields) == 0 || len(fields) > 100 {
		return Patch[T]{}, fmt.Errorf("%w：update_mask 需要有效路径", ErrInvalid)
	}
	m := make(map[string]json.RawMessage, len(fields))
	order := slices.Clone(fields)
	slices.Sort(order)
	value := reflect.ValueOf(input)
	for i, key := range order {
		if i > 0 && (key == order[i-1] || strings.HasPrefix(key, order[i-1]+".")) {
			return Patch[T]{}, fmt.Errorf("%w：掩码重复或父子重叠", ErrInvalid)
		}
		field, err := locate(value, key)
		if err != nil {
			return Patch[T]{}, err
		}
		data, err := json.Marshal(field.Interface())
		if err != nil {
			return Patch[T]{}, err
		}
		m[key] = data
	}
	return Patch[T]{m}, nil
}

// Apply 在当前聚合上执行显式字段替换，保留其余字段。
func (p Patch[T]) Apply(current T) (T, error) {
	result := reflect.ValueOf(&current).Elem()
	for key, data := range p.Values {
		field, err := locate(result, key)
		if err != nil {
			return current, err
		}
		next := reflect.New(field.Type())
		if err := json.Unmarshal(data, next.Interface()); err != nil {
			return current, err
		}
		field.Set(next.Elem())
	}
	return current, nil
}

// locate 只遍历带 JSON 名称的公开模型字段，禁止穿过数组或整体替换的值对象。
func locate(v reflect.Value, key string) (reflect.Value, error) {
	invalid := fmt.Errorf("%w：不支持字段路径 %q", ErrInvalid, key)
	parts := strings.Split(key, ".")
	for i, part := range parts {
		if v.Kind() != reflect.Struct {
			return reflect.Value{}, invalid
		}
		found := false
		for f := range v.NumField() {
			info := v.Type().Field(f)
			name, _, _ := strings.Cut(info.Tag.Get("json"), ",")
			if name != part || name == "" || name == "-" || !info.IsExported() {
				continue
			}
			if info.Tag.Get("patch") == "whole" && i < len(parts)-1 {
				return reflect.Value{}, invalid
			}
			v, found = v.Field(f), true
			break
		}
		if !found {
			return reflect.Value{}, invalid
		}
	}
	return v, nil
}
