package in.cargobid;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import java.util.Map;

@RestController
class HealthController {
    private final JdbcTemplate jdbc;
    HealthController(JdbcTemplate jdbc) { this.jdbc=jdbc; }
    @GetMapping("/api/health") Map<String,Object> health() {
        jdbc.queryForObject("SELECT 1",Integer.class);
        return Map.of("ok",true,"database","connected");
    }
}
