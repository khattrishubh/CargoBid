package in.cargobid;

import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.servlet.resource.NoResourceFoundException;
import java.util.Map;

@RestControllerAdvice
class ApiErrors {
    @ExceptionHandler(ApiException.class) ResponseEntity<?> api(ApiException e) {
        var body=Json.object().put("error",e.getMessage());
        if (e.revision!=null) body.put("revision",e.revision);
        return ResponseEntity.status(e.status).body(body);
    }
    @ExceptionHandler(DataIntegrityViolationException.class) ResponseEntity<?> conflict(Exception e) {
        return ResponseEntity.status(409).body(Map.of("error","An account with that username or email already exists."));
    }
    @ExceptionHandler(DataAccessException.class) ResponseEntity<?> database(Exception e) {
        LoggerFactory.getLogger(ApiErrors.class).error("Database request failed",e);
        return ResponseEntity.status(503).body(Map.of("error","Database is unavailable. Try again shortly."));
    }
    @ExceptionHandler({HttpMessageNotReadableException.class, org.springframework.web.method.annotation.MethodArgumentTypeMismatchException.class}) ResponseEntity<?> invalid(Exception e) {
        return ResponseEntity.badRequest().body(Map.of("error","Invalid request."));
    }
    @ExceptionHandler(NoResourceFoundException.class) ResponseEntity<?> missing(Exception e) {
        return ResponseEntity.status(404).body(Map.of("error","Resource not found."));
    }
}
