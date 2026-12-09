enum UserRole {
  patient,
  doctor,
  admin;

  String get label {
    switch (this) {
      case UserRole.patient:
        return 'Patient';
      case UserRole.doctor:
        return 'Doctor';
      case UserRole.admin:
        return 'Hospital Admin';
    }
  }

  static UserRole fromString(String? value) {
    switch (value?.toLowerCase()) {
      case 'doctor':
        return UserRole.doctor;
      case 'admin':
      case 'hospital_administrator':
      case 'super_admin':
        return UserRole.admin;
      default:
        return UserRole.patient;
    }
  }
}

class UserSession {
  final String uid;
  final String email;
  final String phone;
  final UserRole role;
  final String? hospitalId;
  final String displayName;
  final int lastActiveAtMs;

  const UserSession({
    required this.uid,
    required this.email,
    this.phone = '+91',
    required this.role,
    this.hospitalId,
    required this.displayName,
    required this.lastActiveAtMs,
  });

  UserSession copyWith({
    String? displayName,
    String? phone,
    int? lastActiveAtMs,
  }) {
    return UserSession(
      uid: uid,
      email: email,
      phone: phone ?? this.phone,
      role: role,
      hospitalId: hospitalId,
      displayName: displayName ?? this.displayName,
      lastActiveAtMs: lastActiveAtMs ?? this.lastActiveAtMs,
    );
  }

  Map<String, dynamic> toJson() => {
        'uid': uid,
        'email': email,
        'phone': phone,
        'role': role.name,
        if (hospitalId != null) 'hospitalId': hospitalId,
        'displayName': displayName,
        'lastActiveAt': lastActiveAtMs,
      };

  factory UserSession.fromJson(Map<String, dynamic> json) {
    return UserSession(
      uid: json['uid']?.toString() ?? '',
      email: json['email']?.toString() ?? '',
      phone: json['phone']?.toString() ?? '+91',
      role: UserRole.fromString(json['role']?.toString()),
      hospitalId: json['hospitalId']?.toString(),
      displayName: json['displayName']?.toString() ?? 'Olmera User',
      lastActiveAtMs: (json['lastActiveAt'] as num?)?.toInt() ??
          DateTime.now().millisecondsSinceEpoch,
    );
  }
}
