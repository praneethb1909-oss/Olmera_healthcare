/// Domain & network exception types for Olmera Healthcare.
class AppException implements Exception {
  final String message;
  final int? statusCode;
  final String? code;

  const AppException(this.message, {this.statusCode, this.code});

  @override
  String toString() => message;
}

class NetworkPinningException extends AppException {
  const NetworkPinningException(super.message)
      : super(code: 'PINNED_HOST_VIOLATION');
}

class AuthException extends AppException {
  const AuthException(super.message, {super.statusCode, super.code});
}

class ValidationException extends AppException {
  const ValidationException(super.message) : super(code: 'VALIDATION_ERROR');
}
