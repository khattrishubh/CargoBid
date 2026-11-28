package in.cargobid;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication(exclude = org.springframework.boot.autoconfigure.security.servlet.UserDetailsServiceAutoConfiguration.class)
public class CargoBidApplication {
    public static void main(String[] args) {
        SpringApplication.run(CargoBidApplication.class, args);
    }
}
