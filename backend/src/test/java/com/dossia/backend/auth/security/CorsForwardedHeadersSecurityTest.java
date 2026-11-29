package com.dossia.backend.auth.security;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {
        "server.forward-headers-strategy=framework",
        "dossia.security.cors.allowed-origins=http://localhost:5173,https://trusted.dossia.ma"
})
@AutoConfigureMockMvc
class CorsForwardedHeadersSecurityTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    @DisplayName("Same-origin HTTPS POST behind Traefik+Nginx forwarded headers passes CORS")
    void sameOriginBehindTlsProxyPassesCors() throws Exception {
        mockMvc.perform(post("/api/v1/auth/login")
                        .header("Origin", "https://dossia.51.170.132.224.sslip.io")
                        .header("Host", "dossia.51.170.132.224.sslip.io")
                        .header("X-Forwarded-Proto", "https")
                        .header("X-Forwarded-Host", "dossia.51.170.132.224.sslip.io")
                        .header("X-Forwarded-Port", "443")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().is(not(403)))
                .andExpect(content().string(not("Invalid CORS request")));
    }

    @Test
    @DisplayName("Explicitly configured CORS origin is permitted")
    void configuredCorsOriginIsPermitted() throws Exception {
        mockMvc.perform(post("/api/v1/auth/login")
                        .header("Origin", "https://trusted.dossia.ma")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().is(not(403)))
                .andExpect(content().string(not("Invalid CORS request")));
    }

    @Test
    @DisplayName("Untrusted cross-origin POST is rejected with 403 Invalid CORS request")
    void untrustedOriginIsRejected() throws Exception {
        mockMvc.perform(post("/api/v1/auth/login")
                        .header("Origin", "https://evil.example.com")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isForbidden());
    }
}
