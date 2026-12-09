import 'package:geolocator/geolocator.dart';

class ClinicLocation {
  final String id;
  final String name;
  final String address;
  final double latitude;
  final double longitude;
  final String emergencyPhone;

  const ClinicLocation({
    required this.id,
    required this.name,
    required this.address,
    required this.latitude,
    required this.longitude,
    required this.emergencyPhone,
  });
}

class LocationService {
  static const List<ClinicLocation> networkClinics = [
    ClinicLocation(
      id: 'hosp-1',
      name: 'Olmera Institute of Medical Sciences',
      address: 'Banjara Hills Road No. 12, Hyderabad',
      latitude: 17.4126,
      longitude: 78.4398,
      emergencyPhone: '+91 40 2335 9000',
    ),
    ClinicLocation(
      id: 'hosp-2',
      name: 'Olmera Center for Health',
      address: 'Jubilee Hills Check Post, Hyderabad',
      latitude: 17.4285,
      longitude: 78.4120,
      emergencyPhone: '+91 40 2355 4100',
    ),
    ClinicLocation(
      id: 'hosp-3',
      name: 'Olmera Care Hospital',
      address: 'Madhapur HITEC City Main Rd, Hyderabad',
      latitude: 17.4486,
      longitude: 78.3908,
      emergencyPhone: '+91 40 2311 7200',
    ),
  ];

  Future<Position?> getCurrentPosition() async {
    final enabled = await Geolocator.isLocationServiceEnabled();
    if (!enabled) return null;
    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
      if (permission == LocationPermission.denied) return null;
    }
    if (permission == LocationPermission.deniedForever) return null;
    return Geolocator.getCurrentPosition(
      locationSettings: const LocationSettings(
        accuracy: LocationAccuracy.medium,
        timeLimit: Duration(seconds: 8),
      ),
    );
  }

  double distanceKm(
    double startLat,
    double startLng,
    double endLat,
    double endLng,
  ) {
    return Geolocator.distanceBetween(startLat, startLng, endLat, endLng) /
        1000.0;
  }
}
