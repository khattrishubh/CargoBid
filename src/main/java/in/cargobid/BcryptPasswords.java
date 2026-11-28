package in.cargobid;

import org.springframework.security.crypto.bcrypt.BCrypt;
import org.springframework.security.crypto.password.PasswordEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

final class BcryptPasswords implements PasswordEncoder {
    // Node bcrypt uses the first 72 UTF-8 bytes. Keep existing account passwords compatible.
    private byte[] bytes(CharSequence password) {
        byte[] bytes=password.toString().getBytes(StandardCharsets.UTF_8);
        return bytes.length>72 ? Arrays.copyOf(bytes,72) : bytes;
    }
    @Override public String encode(CharSequence password) {
        return BCrypt.hashpw(bytes(password),BCrypt.gensalt(12));
    }
    @Override public boolean matches(CharSequence password, String hash) {
        try { return hash!=null && BCrypt.checkpw(bytes(password),hash); }
        catch (IllegalArgumentException e) { return false; }
    }
}
