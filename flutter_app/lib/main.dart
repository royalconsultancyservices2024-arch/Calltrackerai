import 'dart:async';
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:intl/intl.dart';
import 'api_service.dart';

void main() {
  runApp(const CallTrackerEmployeeApp());
}

class CallTrackerEmployeeApp extends StatelessWidget {
  const CallTrackerEmployeeApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'CallTracker Employee',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF1D4ED8)),
        useMaterial3: true,
      ),
      darkTheme: ThemeData.dark(useMaterial3: true).copyWith(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF2563EB),
          brightness: Brightness.dark,
        ),
      ),
      home: const AuthGate(),
    );
  }
}

class AuthGate extends StatefulWidget {
  const AuthGate({super.key});
  @override
  State<AuthGate> createState() => _AuthGateState();
}

class _AuthGateState extends State<AuthGate> {
  final ApiService _api = ApiService();
  Map<String, dynamic>? _user;
  bool _checking = true;

  @override
  void initState() {
    super.initState();
    _checkSession();
  }

  Future<void> _checkSession() async {
    final token = await _api.getToken();
    if (token != null) {
      try {
        final me = await _api.getJson('/api/auth/me');
        setState(() => _user = me['user'] as Map<String, dynamic>?);
      } catch (_) {
        await _api.clearToken();
      }
    }
    setState(() => _checking = false);
  }

  @override
  Widget build(BuildContext context) {
    if (_checking) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (_user == null) {
      return LoginScreen(
        api: _api,
        onSignedIn: (u) => setState(() => _user = u),
      );
    }
    return HomeShell(
      api: _api,
      user: _user!,
      onLogout: () async {
        await _api.logout();
        setState(() => _user = null);
      },
    );
  }
}

class LoginScreen extends StatefulWidget {
  final ApiService api;
  final ValueChanged<Map<String, dynamic>> onSignedIn;
  const LoginScreen({super.key, required this.api, required this.onSignedIn});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _idCtrl = TextEditingController();
  final _pwCtrl = TextEditingController();
  bool _loading = false;
  String? _error;

  Future<void> _submit() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.api.login(_idCtrl.text, _pwCtrl.text);
      widget.onSignedIn(res['user'] as Map<String, dynamic>);
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Icon(Icons.phone_in_talk, size: 52, color: Color(0xFF1D4ED8)),
                const SizedBox(height: 16),
                Text(
                  'CallTracker Employee',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 24),
                if (_error != null)
                  Container(
                    padding: const EdgeInsets.all(12),
                    margin: const EdgeInsets.only(bottom: 16),
                    decoration: BoxDecoration(
                      color: Colors.red.shade50,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(_error!, style: TextStyle(color: Colors.red.shade800)),
                  ),
                TextField(
                  controller: _idCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Email, Employee Code, or Mobile',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _pwCtrl,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'Password',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 20),
                FilledButton(
                  onPressed: _loading ? null : _submit,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 12),
                    child: Text(_loading ? 'Signing in...' : 'Sign In'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class HomeShell extends StatefulWidget {
  final ApiService api;
  final Map<String, dynamic> user;
  final VoidCallback onLogout;
  const HomeShell({super.key, required this.api, required this.user, required this.onLogout});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _tab = 0;
  bool _tracking = false;
  Timer? _gpsTimer;
  String _statusMsg = 'Ready';

  Future<Position?> _getPosition() async {
    bool serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) return null;
    LocationPermission perm = await Geolocator.checkPermission();
    if (perm == LocationPermission.denied) {
      perm = await Geolocator.requestPermission();
    }
    if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
      return null;
    }
    return Geolocator.getCurrentPosition(desiredAccuracy: LocationAccuracy.high);
  }

  Future<void> _sendLocation() async {
    final pos = await _getPosition();
    if (pos == null) {
      setState(() => _statusMsg = 'Location permission denied or GPS disabled.');
      return;
    }
    await widget.api.postJson('/api/locations', {
      'latitude': pos.latitude,
      'longitude': pos.longitude,
      'accuracy': pos.accuracy,
      'isTracking': true,
      'addressLabel': 'Flutter Android App',
    });
    setState(() => _statusMsg = 'Updated ${DateFormat.Hm().format(DateTime.now())}');
  }

  Future<void> _toggleTracking() async {
    if (_tracking) {
      _gpsTimer?.cancel();
      setState(() {
        _tracking = false;
        _statusMsg = 'Location sharing stopped';
      });
      return;
    }
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Location Sharing Consent'),
        content: const Text(
          'Your GPS coordinates will be shared with your organization during active shift hours for attendance and visit verification. You can stop sharing at any time.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Allow & Start')),
        ],
      ),
    );
    if (ok != true) return;
    setState(() => _tracking = true);
    await _sendLocation();
    _gpsTimer = Timer.periodic(const Duration(seconds: 60), (_) => _sendLocation());
  }

  Future<void> _checkIn() async {
    final pos = await _getPosition();
    try {
      await widget.api.postJson('/api/attendance/check-in', {
        'latitude': pos?.latitude,
        'longitude': pos?.longitude,
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Checked in successfully')));
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  Future<void> _checkOut() async {
    final pos = await _getPosition();
    try {
      await widget.api.postJson('/api/attendance/check-out', {
        'latitude': pos?.latitude,
        'longitude': pos?.longitude,
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Checked out successfully')));
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  @override
  void dispose() {
    _gpsTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pages = [
      ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Welcome, ${widget.user['name']}', style: Theme.of(context).textTheme.titleMedium),
                  const SizedBox(height: 4),
                  Text('GPS Status: $_statusMsg', style: Theme.of(context).textTheme.bodySmall),
                  const SizedBox(height: 16),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      FilledButton.icon(onPressed: _checkIn, icon: const Icon(Icons.login), label: const Text('Check In')),
                      OutlinedButton.icon(onPressed: _checkOut, icon: const Icon(Icons.logout), label: const Text('Check Out')),
                      FilledButton.tonalIcon(
                        onPressed: _toggleTracking,
                        icon: Icon(_tracking ? Icons.stop : Icons.my_location),
                        label: Text(_tracking ? 'Stop GPS' : 'Start GPS'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
      const Center(child: Text('Calls Module: Connects to GET/POST /api/calls')),
      const Center(child: Text('Visits Module: Connects to GET/POST /api/visits')),
      const Center(child: Text('Leaves & Salary: Connects to /api/leaves & /api/salary')),
    ];

    return Scaffold(
      appBar: AppBar(
        title: const Text('CallTracker'),
        actions: [
          IconButton(onPressed: widget.onLogout, icon: const Icon(Icons.logout), tooltip: 'Logout'),
        ],
      ),
      body: pages[_tab],
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.dashboard_outlined), label: 'Home'),
          NavigationDestination(icon: Icon(Icons.call_outlined), label: 'Calls'),
          NavigationDestination(icon: Icon(Icons.place_outlined), label: 'Visits'),
          NavigationDestination(icon: Icon(Icons.person_outline), label: 'HR'),
        ],
      ),
    );
  }
}
