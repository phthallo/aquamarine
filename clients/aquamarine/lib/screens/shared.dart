import 'package:flutter/material.dart';

import '../api.dart';
import '../theme.dart';

/// A centred column no wider than a form.
class Narrow extends StatelessWidget {
  const Narrow({super.key, required this.child, this.maxWidth = 440});
  final Widget child;
  final double maxWidth;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: maxWidth),
        child: Padding(padding: const EdgeInsets.all(24), child: child),
      ),
    );
  }
}

class SectionTitle extends StatelessWidget {
  const SectionTitle(this.text, {super.key, this.trailing});
  final String text;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 6),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(text, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.tones.ink2)),
          ?trailing,
        ],
      ),
    );
  }
}

class EmptyLine extends StatelessWidget {
  const EmptyLine(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
      child: Text(text, style: TextStyle(color: context.tones.ink3)),
    );
  }
}

class Muted extends StatelessWidget {
  const Muted(this.text, {super.key, this.size = 13});
  final String text;
  final double size;

  @override
  Widget build(BuildContext context) => Text(text, style: TextStyle(color: context.tones.ink2, fontSize: size));
}

/// A small coloured dot for a project or tag colour.
class Dot extends StatelessWidget {
  const Dot(this.color, {super.key});
  final String? color;

  @override
  Widget build(BuildContext context) {
    final c = swatch(color) ?? context.tones.ink3;
    return Container(width: 8, height: 8, decoration: BoxDecoration(color: c, shape: BoxShape.circle));
  }
}

Color? swatch(String? name) => switch (name) {
      'gray' => const Color(0xFF6B6B66),
      'blue' => const Color(0xFF2F5FD0),
      'teal' => const Color(0xFF0F7F82),
      'green' => const Color(0xFF2B7A45),
      'amber' => const Color(0xFFA35F07),
      'rose' => const Color(0xFFBF3A5A),
      'violet' => const Color(0xFF6243C9),
      _ => null,
    };

void showError(BuildContext context, Object error) {
  final message = error is ApiError ? error.message : 'Something went wrong. Try again.';
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

void showNote(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message), duration: const Duration(seconds: 2)));
}

/// Runs [action] and reports an API failure in a snackbar.
Future<bool> attempt(BuildContext context, Future<void> Function() action) async {
  try {
    await action();
    return true;
  } catch (e) {
    if (context.mounted) showError(context, e);
    return false;
  }
}
