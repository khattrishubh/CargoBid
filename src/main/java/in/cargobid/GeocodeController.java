package in.cargobid;

import org.springframework.web.bind.annotation.*;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;

@RestController
class GeocodeController {
    private final HttpClient client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();

    @GetMapping("/api/auth/geocode") Object geocode(@RequestParam double lat, @RequestParam(required=false) Double lon, @RequestParam(required=false) Double lng) {
        double longitude=lon!=null?lon:lng!=null?lng:Double.NaN;
        if (!Double.isFinite(lat) || !Double.isFinite(longitude) || Math.abs(lat)>90 || Math.abs(longitude)>180) throw new ApiException(400,"Invalid coordinates.");
        try {
            var request=HttpRequest.newBuilder(URI.create("https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat="+lat+"&lon="+longitude))
                .header("User-Agent","CargoBid/1.0 (contact: admin@cargobid.in)").timeout(Duration.ofMillis(3500)).build();
            var response=client.send(request,HttpResponse.BodyHandlers.ofString());
            var data=Json.read(response.body());
            if (response.statusCode()==200 && data.path("address").isObject()) {
                var address=data.path("address");
                String city=Json.first(address.path("city"),address.path("town"),address.path("village"),address.path("municipality"),address.path("county"),address.path("state_district"));
                String state=Json.text(address,"state");
                String road=Json.text(address,"road");
                String suburb=Json.first(address.path("suburb"),address.path("neighbourhood"),address.path("industrial"),address.path("commercial"));
                String location=join(city,state);
                String street=join(road,suburb);
                return Json.object().put("location",location.isEmpty()?Json.text(data,"display_name"):location).put("city",city).put("state",state)
                    .put("pincode",Json.text(address,"postcode")).put("address",street.isEmpty()?Json.text(data,"display_name"):street).put("lat",lat).put("lng",longitude);
            }
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        catch (Exception ignored) { }
        var point=Json.object().put("lat",lat).put("lng",longitude);
        String closest=null; double distance=Double.MAX_VALUE;
        var names=StateNormalizer.CITIES.fieldNames();
        while (names.hasNext()) {
            String name=names.next(); double d=StateNormalizer.distance(point,StateNormalizer.CITIES.path(name));
            if (d<distance) { closest=name; distance=d; }
        }
        if (closest!=null && distance<=350) {
            String state=Json.text(StateNormalizer.CITIES.path(closest),"state");
            return Json.object().put("location",closest+", "+state).put("city",closest).put("state",state).put("pincode","").put("address","").put("lat",lat).put("lng",longitude).put("fallback",true);
        }
        throw new ApiException(502,"Location lookup failed. Try entering your city manually.");
    }
    private String join(String a, String b) { return String.join(", ",List.of(a,b).stream().filter(s -> !s.isEmpty()).toList()); }
}
