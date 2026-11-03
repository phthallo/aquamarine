import 'package:aquamarine/format.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('times follow the workspace time format', () {
    final at = DateTime(2026, 11, 2, 14, 5);
    expect(fmtTime(at, '24h'), '14:05');
    expect(fmtTime(at, '12h'), '2:05 pm');
    expect(fmtTime(DateTime(2026, 11, 2, 0, 30), '12h'), '12:30 am');
    expect(fmtTime(null, '24h'), '');
  });

  test('durations read like the web app', () {
    expect(fmtMinutes(20), '20 min');
    expect(fmtMinutes(90), '1 h 30 min');
    expect(fmtMinutes(120), '2 h');
    expect(fmtSecondsShort(45), '45s');
    expect(fmtSecondsShort(600), '10 min');
    expect(fmtSecondsShort(3600), '1 h');
  });

  test('the step clock counts down past zero', () {
    expect(fmtClock(245), '4:05');
    expect(fmtClock(3730), '1:02:10');
    expect(fmtClock(-61), '-1:01');
  });
}
