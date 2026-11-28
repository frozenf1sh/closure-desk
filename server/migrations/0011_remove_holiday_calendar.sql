-- 桌面翻页日历改为自动展示文章最近更新与临近节气，清理废弃的假期配置单例。
delete from desk_settings where name = 'holiday_calendar';
delete from desk_imports where kind = 'setting' and source_key = 'holiday_calendar';
