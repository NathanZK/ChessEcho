package com.chessprobe.desktop

import com.fasterxml.jackson.databind.ObjectMapper
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.core.env.Environment
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.ActiveProfiles
import java.net.Socket
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The backend as the desktop shell starts it: profile `desktop`, a fresh data directory, a launch secret and
 * an exported interface. Requests are written to a raw socket so the test controls `Host`, `Origin` and cookies
 * exactly, as a hostile page or a rebinding attack would.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("desktop")
class DesktopProfileIntegrationTest {
    @LocalServerPort
    private var port: Int = 0

    @Autowired
    private lateinit var jdbcTemplate: JdbcTemplate

    @Autowired
    private lateinit var environment: Environment

    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private lateinit var handlerMapping: org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping

    private val json = ObjectMapper()

    private data class Reply(
        val status: Int,
        val headers: List<String>,
        val body: String,
    ) {
        fun header(name: String): List<String> =
            headers.filter { it.startsWith("$name:", ignoreCase = true) }.map { it.substringAfter(':').trim() }

        fun cookie(name: String): String? =
            header("Set-Cookie").firstOrNull { it.startsWith("$name=") }?.substringAfter('=')?.substringBefore(';')
    }

    private fun request(
        path: String,
        method: String = "GET",
        host: String? = null,
        cookies: Map<String, String> = mapOf("CHESSPROBE_LAUNCH" to SECRET),
        headers: Map<String, String> = emptyMap(),
    ): Reply {
        Socket("127.0.0.1", port).use { socket ->
            val lines =
                buildList {
                    add("$method $path HTTP/1.1")
                    add("Host: ${host ?: "127.0.0.1:$port"}")
                    if (cookies.isNotEmpty()) add("Cookie: " + cookies.entries.joinToString("; ") { "${it.key}=${it.value}" })
                    headers.forEach { (name, value) -> add("$name: $value") }
                    add("Content-Length: 0")
                    add("Connection: close")
                }
            socket.getOutputStream().write((lines.joinToString("\r\n") + "\r\n\r\n").toByteArray())
            val raw = socket.getInputStream().readBytes().toString(Charsets.ISO_8859_1)
            val head = raw.substringBefore("\r\n\r\n").split("\r\n")
            return Reply(head.first().split(" ")[1].toInt(), head.drop(1), raw.substringAfter("\r\n\r\n"))
        }
    }

    @Test
    fun `the first request signs the local user in and later requests are the same user`() {
        val first = request("/api/me")
        assertEquals(200, first.status, first.body)
        val session = assertNotNull(first.cookie("CHESSPROBE_SESSION"), "a session cookie is set")
        val userId =
            json
                .readTree(
                    first.body
                        .substringAfter("{")
                        .let { "{$it" }
                        .substringBeforeLast("}") + "}",
                ).path("userId")
                .asText()
        assertTrue(userId.isNotBlank())

        val again = request("/api/me", cookies = mapOf("CHESSPROBE_LAUNCH" to SECRET, "CHESSPROBE_SESSION" to session))
        assertEquals(200, again.status)
        assertContains(again.body, userId)
        val withoutSessionCookie = request("/api/me")
        assertContains(withoutSessionCookie.body, userId, message = "a request without the cookie is still the one local user")
        assertEquals(1, jdbcTemplate.queryForObject("SELECT count(*) FROM app_user", Int::class.java))
    }

    @Test
    fun `an api request without the launch secret is refused and reaches no session`() {
        assertEquals(403, request("/api/me", cookies = emptyMap()).status)
        assertEquals(403, request("/api/me", cookies = mapOf("CHESSPROBE_LAUNCH" to "0".repeat(64))).status)
        assertEquals(403, request("/api/desktop/status", cookies = emptyMap()).status)
    }

    @Test
    fun `a request for another host name is refused even with the secret`() {
        val rebound = request("/api/me", host = "attacker.example:$port")
        assertEquals(403, rebound.status)
        assertFalse(rebound.body.contains("userId"))
        assertEquals(403, request("/", host = "attacker.example").status)
        assertEquals(200, request("/api/me", host = "localhost:$port").status)
    }

    @Test
    fun `a cross-origin request is refused and no cors header is offered`() {
        val crossSite = request("/api/me", headers = mapOf("Origin" to "https://attacker.example"))
        assertEquals(403, crossSite.status)
        val preflight =
            request(
                "/api/accounts",
                method = "OPTIONS",
                headers = mapOf("Origin" to "http://localhost:3000", "Access-Control-Request-Method" to "POST"),
            )
        assertEquals(403, preflight.status)
        assertTrue(preflight.header("Access-Control-Allow-Origin").isEmpty())
        assertEquals(200, request("/api/me", headers = mapOf("Origin" to "http://127.0.0.1:$port")).status)
    }

    @Test
    fun `a state-changing request still needs the csrf token and signing out does not strand the user`() {
        assertEquals(403, request("/api/logout", method = "POST").status)
        val token = "t".repeat(32)
        val out =
            request(
                "/api/logout",
                method = "POST",
                cookies = mapOf("CHESSPROBE_LAUNCH" to SECRET, "XSRF-TOKEN" to token),
                headers = mapOf("X-XSRF-TOKEN" to token),
            )
        assertTrue(out.status in 200..299, "logout answered ${out.status}: ${out.body}")
        assertEquals(200, request("/api/me").status)
    }

    @Test
    fun `the interface is served from the same origin with pages, assets and cache rules`() {
        val index = request("/", cookies = emptyMap())
        assertEquals(200, index.status)
        assertContains(index.body, "chessprobe-index")
        assertContains(index.header("Cache-Control").single(), "no-cache")
        for (path in listOf("/login", "/login/", "/login/index.html")) {
            val page = request(path, cookies = emptyMap())
            assertEquals(200, page.status, path)
            assertContains(page.body, "chessprobe-login")
        }
        val asset = request("/_next/static/chunks/app.js", cookies = emptyMap())
        assertEquals(200, asset.status)
        assertContains(asset.header("Cache-Control").single(), "immutable")
        assertEquals(404, request("/no-such-page", cookies = emptyMap()).status)
        assertEquals(404, request("/..%2f..%2fchessprobe.db", cookies = emptyMap()).status.let { if (it == 400) 404 else it })
    }

    @Test
    fun `there is no registration or password sign-in`() {
        val token = "t".repeat(32)
        for (path in listOf("/api/register", "/api/login")) {
            val reply =
                request(
                    path,
                    method = "POST",
                    cookies = mapOf("CHESSPROBE_LAUNCH" to SECRET, "XSRF-TOKEN" to token),
                    headers = mapOf("X-XSRF-TOKEN" to token),
                )
            assertEquals(404, reply.status, path)
        }
        assertEquals(0, jdbcTemplate.queryForObject("SELECT count(*) FROM local_credential", Int::class.java), "no password account exists")
    }

    @Test
    fun `no spelling of an api url gets past the launch secret`() {
        // Each of these is routed to the API by Spring (or might be) although it does not start with "/api/"
        // as written. None may answer as the API does without the secret.
        val spellings =
            listOf(
                "/%61pi/me",
                "/api;/me",
                "/api;x=1/me",
                "/api/me;x=1",
                "//api/me",
                "/x/../api/me",
                "/./api/me",
                "/api/%6De",
                "/API/me",
                "/api;x=1/desktop/status",
                "/%61pi/accounts",
            )
        for (path in spellings) {
            val reply = request(path, cookies = emptyMap())
            assertTrue(reply.status != 200, "$path answered 200 without the launch secret")
            assertFalse(reply.body.contains("userId"), "$path leaked the user without the launch secret")
            assertTrue(reply.cookie("CHESSPROBE_SESSION") == null, "$path was given a session without the launch secret")
        }
        val token = "t".repeat(32)
        val write =
            request(
                "/%61pi/accounts",
                method = "POST",
                cookies = mapOf("XSRF-TOKEN" to token),
                headers = mapOf("X-XSRF-TOKEN" to token),
            )
        assertTrue(write.status in listOf(400, 403, 404), "a write through an encoded path answered ${write.status}")
        val register =
            request(
                "/api;/register",
                method = "POST",
                cookies = mapOf("CHESSPROBE_LAUNCH" to SECRET, "XSRF-TOKEN" to token),
                headers = mapOf("X-XSRF-TOKEN" to token),
            )
        assertTrue(register.status in listOf(400, 404), "registration through a path parameter answered ${register.status}")
    }

    @Test
    fun `every controller lives under api, so the launch secret covers all of them`() {
        val outside =
            handlerMapping.handlerMethods.keys
                .flatMap { it.patternValues }
                .filterNot { it.startsWith("/api/") || it == "/error" }
        assertEquals(emptyList(), outside, "a controller path outside /api would skip the launch-secret check")
    }

    @Test
    fun `responses cannot be framed by another page`() {
        for (path in listOf("/", "/api/me")) {
            val reply = request(path)
            assertEquals(listOf("DENY"), reply.header("X-Frame-Options"), path)
            assertEquals(listOf("nosniff"), reply.header("X-Content-Type-Options"), path)
        }
    }

    @Test
    fun `status reports ready and names an engine problem`() {
        val status = request("/api/desktop/status")
        assertEquals(200, status.status, status.body)
        assertContains(status.body, "\"ready\":true")
        assertContains(status.body, "\"available\":false")
    }

    @Test
    fun `data lives in the data directory on sqlite, bound to loopback, with no api documentation exposed`() {
        assertTrue(Files.isRegularFile(dataDirectory.resolve("chessprobe.db")))
        assertTrue(Files.isDirectory(dataDirectory.resolve("logs")))
        assertTrue(Files.isDirectory(dataDirectory.resolve("backups")))
        assertEquals("127.0.0.1", environment.getProperty("server.address"))
        assertEquals("SQLite", jdbcTemplate.dataSource!!.connection.use { it.metaData.databaseProductName })
        assertEquals(1, jdbcTemplate.queryForObject("SELECT count(*) FROM flyway_schema_history", Int::class.java))
        assertEquals(404, request("/v3/api-docs").status)
    }

    companion object {
        private const val SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

        // System properties, set before the context starts: the data directory is chosen by an environment
        // post-processor, which runs before @DynamicPropertySource values exist. Without this the test would
        // use the real per-user data directory.
        private val root: Path = Files.createTempDirectory("chessprobe-desktop-test")
        private val dataDirectory: Path = root.resolve("data dir")
        private val uiDirectory: Path =
            Files.createDirectories(root.resolve("ui")).also { ui ->
                Files.writeString(ui.resolve("index.html"), "<html>chessprobe-index</html>")
                Files.createDirectories(ui.resolve("login"))
                Files.writeString(ui.resolve("login").resolve("index.html"), "<html>chessprobe-login</html>")
                Files.createDirectories(ui.resolve("_next/static/chunks"))
                Files.writeString(ui.resolve("_next/static/chunks/app.js"), "console.log('chessprobe')")
            }
        private val settings =
            mapOf(
                "chessprobe.desktop.data-dir" to dataDirectory.toString(),
                "chessprobe.desktop.launch-secret" to SECRET,
                "chessprobe.desktop.ui-dir" to uiDirectory.toString(),
                "server.port" to "0",
                "chess.stockfish.require-mock" to "true",
            )

        init {
            settings.forEach(System::setProperty)
        }

        @JvmStatic
        @AfterAll
        fun clearSettings() {
            settings.keys.forEach(System::clearProperty)
        }
    }
}
