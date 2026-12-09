import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_storage/firebase_storage.dart';
import '../../firebase_options.dart';

class FirebaseService {
  FirebaseService._();

  static bool _initialized = false;

  static bool get isReady => _initialized;

  static Future<void> initialize() async {
    if (_initialized) return;
    try {
      await Firebase.initializeApp(
        options: DefaultFirebaseOptions.currentPlatform,
      );
      _initialized = true;
    } catch (_) {
      _initialized = false;
    }
  }

  static FirebaseAuth? get auth => isReady ? FirebaseAuth.instance : null;
  static FirebaseFirestore? get firestore =>
      isReady ? FirebaseFirestore.instance : null;
  static FirebaseStorage? get storage =>
      isReady ? FirebaseStorage.instance : null;
}
