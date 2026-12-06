package com.chessprobe.config

import com.chessprobe.controller.PuzzleController
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.scheduling.annotation.EnableAsync
import org.springframework.web.client.RestClient
import org.springframework.web.servlet.config.annotation.CorsRegistry
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer

/**
 * Application-wide Spring wiring: enables `@Async`, binds the `@ConfigurationProperties` classes,
 * and exposes the shared [RestClient] plus an MVC configurer.
 *
 * CORS allows credentialed requests only from `http://localhost:3000` and `http://127.0.0.1:3000`
 * (the Next.js dev origins) and only the `Content-Type`, `X-XSRF-TOKEN`, `X-Discovery-Job-Token` and
 * `X-Analysis-Token` request headers, and lets them read the `X-Queue-Started-At` response header. The configurer
 * also registers the case-insensitive request-parameter converters
 * for `PlayerColor`, `Platform` and `TimeControl`.
 */
@Configuration
@EnableAsync
@EnableConfigurationProperties(
    ChessPubApiProperties::class,
    PracticalEvidenceProperties::class,
    SessionCookieProperties::class,
    PositionClusteringProperties::class,
    StockfishProperties::class,
)
class AppConfig {
    @Bean
    fun restClientBuilder(): RestClient.Builder = RestClient.builder()

    @Bean
    fun restClient(builder: RestClient.Builder): RestClient = builder.build()

    /**
     * CORS for the origins in `chessprobe.cors.allowed-origins` (default: the Next.js development and production
     * server on port 3000). An empty list registers no mapping: the desktop build serves the interface from the
     * backend's own origin and accepts no cross-origin request.
     */
    @Bean
    fun corsConfigurer(
        @Value("\${chessprobe.cors.allowed-origins:http://localhost:3000,http://127.0.0.1:3000}") allowedOrigins: List<String>,
        stringToPlayerColorConverter: StringToPlayerColorConverter,
        stringToPlatformConverter: StringToPlatformConverter,
        stringToTimeControlConverter: StringToTimeControlConverter,
    ): WebMvcConfigurer =
        object : WebMvcConfigurer {
            override fun addCorsMappings(registry: CorsRegistry) {
                val origins = allowedOrigins.map { it.trim() }.filter { it.isNotEmpty() }
                if (origins.isEmpty()) return
                registry
                    .addMapping("/**")
                    .allowedOrigins(*origins.toTypedArray())
                    .allowedMethods("GET", "POST", "PUT", "DELETE", "OPTIONS")
                    .allowedHeaders("Content-Type", "X-XSRF-TOKEN", "X-Discovery-Job-Token", "X-Analysis-Token")
                    .exposedHeaders(PuzzleController.QUEUE_STARTED_AT_HEADER)
                    .allowCredentials(true)
            }

            override fun addFormatters(registry: org.springframework.format.FormatterRegistry) {
                registry.addConverter(stringToPlayerColorConverter)
                registry.addConverter(stringToPlatformConverter)
                registry.addConverter(stringToTimeControlConverter)
            }
        }
}
