package com.dossia.backend;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.core.io.FileSystemResource;
import org.springframework.test.web.servlet.MockMvc;

import java.util.Properties;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {
        "management.endpoints.web.exposure.include=health",
        "management.endpoint.health.probes.enabled=true",
        "management.endpoint.health.show-details=when_authorized"
})
@AutoConfigureMockMvc
class HealthProbesIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    @DisplayName("Actuator health, liveness, and readiness probes return 200 UP")
    void healthProbesAreUp() throws Exception {
        mockMvc.perform(get("/actuator/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"));

        mockMvc.perform(get("/actuator/health/liveness"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"));

        mockMvc.perform(get("/actuator/health/readiness"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"));
    }

    @Test
    @DisplayName("Sensitive actuator endpoints remain unexposed")
    void sensitiveActuatorEndpointsNotExposed() throws Exception {
        mockMvc.perform(get("/actuator/env"))
                .andExpect(status().isNotFound());

        mockMvc.perform(get("/actuator/beans"))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("Production application.yml and application-prod.yml configure graceful shutdown and probes")
    void productionConfigEnforcesGracefulShutdownAndProbes() {
        YamlPropertiesFactoryBean baseYaml = new YamlPropertiesFactoryBean();
        baseYaml.setResources(new FileSystemResource("src/main/resources/application.yml"));
        Properties baseProps = baseYaml.getObject();

        assertThat(baseProps).isNotNull();
        assertThat(baseProps.getProperty("server.shutdown")).isEqualTo("graceful");
        assertThat(baseProps.getProperty("spring.lifecycle.timeout-per-shutdown-phase")).isEqualTo("30s");
        assertThat(baseProps.getProperty("management.endpoints.web.exposure.include")).isEqualTo("health");
        assertThat(baseProps.getProperty("management.endpoint.health.probes.enabled")).isEqualTo("true");
        assertThat(baseProps.getProperty("management.endpoint.health.show-details")).isEqualTo("when_authorized");

        YamlPropertiesFactoryBean prodYaml = new YamlPropertiesFactoryBean();
        prodYaml.setResources(new FileSystemResource("src/main/resources/application-prod.yml"));
        Properties prodProps = prodYaml.getObject();

        assertThat(prodProps).isNotNull();
        assertThat(prodProps.getProperty("spring.jpa.show-sql")).isEqualTo("false");
        assertThat(prodProps.getProperty("spring.jpa.properties.hibernate.format_sql")).isEqualTo("false");
    }
}
