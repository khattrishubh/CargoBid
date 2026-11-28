package in.cargobid;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;
class BcryptPasswordsTest {
    @Test void matchesNodeHashesAcrossUtf8ByteBoundary() {
        var encoder=new BcryptPasswords();
        String password="a".repeat(71)+"शुभ";
        assertThat(encoder.matches(password,"$2b$04$eRI9X0A5v4DXS5H6T6eQ2OusBHcP7sQsWhiJNpM/JQb4JYb1RBVLu")).isTrue();
        assertThat(encoder.matches(password,encoder.encode(password))).isTrue();
    }
}
