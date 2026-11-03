import 'package:flutter/material.dart';

import '../main.dart';
import 'capture.dart';
import 'inbox.dart';
import 'pages.dart';
import 'routines.dart';
import 'settings.dart';
import 'today.dart';

/// Navigation shell: a bottom bar on phones, a rail on wide windows.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  int _index = 0;
  bool _started = false;

  static const _tabs = [
    (label: 'Today', icon: Icons.today_outlined, selected: Icons.today),
    (label: 'Inbox', icon: Icons.inbox_outlined, selected: Icons.inbox),
    (label: 'Routines', icon: Icons.repeat, selected: Icons.repeat),
    (label: 'Pages', icon: Icons.description_outlined, selected: Icons.description),
    (label: 'Settings', icon: Icons.settings_outlined, selected: Icons.settings),
  ];

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    final store = StoreScope.of(context);
    _index = switch (store.pref('start_page', 'today')) {
      'inbox' => 1,
      'routines' => 2,
      'pages' => 3,
      _ => 0,
    };
    final shared = store.pendingShare;
    if (shared != null && shared.isNotEmpty) {
      store.pendingShare = null;
      WidgetsBinding.instance.addPostFrameCallback((_) => showCapture(context, initialText: shared));
    }
    final note = store.pendingNote;
    if (note != null) {
      store.pendingNote = null;
      WidgetsBinding.instance.addPostFrameCallback((_) => openNote(context, note));
    }
  }

  @override
  Widget build(BuildContext context) {
    final store = StoreScope.of(context);
    final wide = MediaQuery.sizeOf(context).width >= 720;
    final inboxCount = store.inbox.length;
    final body = IndexedStack(
      index: _index,
      children: const [TodayScreen(), InboxScreen(), RoutinesScreen(), PagesScreen(), SettingsScreen()],
    );
    final fab = FloatingActionButton(
      onPressed: () => showCapture(context),
      tooltip: 'Capture',
      child: const Icon(Icons.add),
    );

    if (wide) {
      return Scaffold(
        body: Row(
          children: [
            NavigationRail(
              selectedIndex: _index,
              onDestinationSelected: (i) => setState(() => _index = i),
              labelType: NavigationRailLabelType.all,
              leading: Padding(padding: const EdgeInsets.only(bottom: 8, top: 8), child: fab),
              destinations: [
                for (final (i, t) in _tabs.indexed)
                  NavigationRailDestination(
                    icon: _badge(Icon(t.icon), i == 1 ? inboxCount : 0),
                    selectedIcon: _badge(Icon(t.selected), i == 1 ? inboxCount : 0),
                    label: Text(t.label),
                  ),
              ],
            ),
            const VerticalDivider(),
            Expanded(child: body),
          ],
        ),
      );
    }
    return Scaffold(
      body: body,
      floatingActionButton: _index == 4 ? null : fab,
      bottomNavigationBar: NavigationBar(
        selectedIndex: _index,
        onDestinationSelected: (i) => setState(() => _index = i),
        destinations: [
          for (final (i, t) in _tabs.indexed)
            NavigationDestination(
              icon: _badge(Icon(t.icon), i == 1 ? inboxCount : 0),
              selectedIcon: _badge(Icon(t.selected), i == 1 ? inboxCount : 0),
              label: t.label,
            ),
        ],
      ),
    );
  }

  Widget _badge(Widget icon, int count) => count == 0 ? icon : Badge.count(count: count, child: icon);
}
