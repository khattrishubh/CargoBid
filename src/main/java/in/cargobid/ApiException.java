package in.cargobid;

class ApiException extends RuntimeException {
    final int status;
    final Long revision;
    ApiException(int status, String message) { this(status, message, null); }
    ApiException(int status, String message, Long revision) {
        super(message);
        this.status = status;
        this.revision = revision;
    }
}
