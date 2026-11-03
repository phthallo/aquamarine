/// Time and duration formatting, following the workspace's time format.
String fmtTime(DateTime? at, String timeFormat) {
  if (at == null) return '';
  final local = at.toLocal();
  if (timeFormat == '12h') {
    final hour = local.hour % 12 == 0 ? 12 : local.hour % 12;
    final suffix = local.hour < 12 ? 'am' : 'pm';
    return '$hour:${_two(local.minute)} $suffix';
  }
  return '${_two(local.hour)}:${_two(local.minute)}';
}

String fmtMinutes(int? minutes) {
  if (minutes == null || minutes == 0) return '';
  if (minutes < 60) return '$minutes min';
  final h = minutes ~/ 60;
  final m = minutes % 60;
  return m == 0 ? '$h h' : '$h h $m min';
}

/// Clock style, as the web routine timer shows it: 4:05 or 1:02:10.
String fmtClock(int seconds) {
  final s = seconds.abs();
  final h = s ~/ 3600;
  final m = (s % 3600) ~/ 60;
  final sec = s % 60;
  final sign = seconds < 0 ? '-' : '';
  return h > 0 ? '$sign$h:${_two(m)}:${_two(sec)}' : '$sign$m:${_two(sec)}';
}

String fmtSecondsShort(int seconds) {
  if (seconds < 60) return '${seconds}s';
  final m = (seconds / 60).round();
  if (m < 60) return '$m min';
  final h = m ~/ 60;
  final rest = m % 60;
  return rest == 0 ? '$h h' : '$h h $rest min';
}

String fmtDate(DateTime d) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return '${days[d.weekday - 1]} ${d.day} ${months[d.month - 1]}';
}

String isoDate(DateTime d) => '${d.year}-${_two(d.month)}-${_two(d.day)}';

DateTime? parseTime(dynamic value) => value is String ? DateTime.tryParse(value) : null;

String _two(int n) => n.toString().padLeft(2, '0');
