package com.chessprobe.integration.service

import com.chessprobe.domain.AsyncJob
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.dto.ImportGamesRequest
import org.junit.jupiter.api.Test
import org.mockito.kotlin.verifyNoInteractions
import org.mockito.kotlin.whenever
import kotlin.reflect.full.memberProperties
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class GameImportServiceAnalysisIntegrationTest : GameImportServiceBaseIntegrationTest() {
    @Test
    fun `executeImportJob imports games and updates UserPositionStats without starting engine analysis`() {
        val request =
            ImportGamesRequest(
                username = "hikaru",
                platform = Platform.CHESS_COM,
                timeControls = listOf(com.chessprobe.domain.TimeControl.BLITZ),
                playerColor = PlayerColor.BOTH,
            )

        val job = gameImportService.createImportJob(request)
        assertEquals("QUEUED", job.status)

        gameImportService.executeImportJob(job.id, request)

        var completedJob: AsyncJob? = null
        var attempts = 0
        while (attempts < 50) {
            val currentJob = asyncJobRepository.findById(job.id).orElse(null)
            if (currentJob != null && currentJob.status in listOf("COMPLETED", "FAILED")) {
                completedJob = currentJob
                break
            }

            Thread.sleep(100)
            attempts++
        }

        assertNotNull(completedJob, "Import job did not complete within timeout")
        assertEquals(1, completedJob.gamesImported)
        assertEquals(0, completedJob.gamesSkipped, "No duplicate games on fresh import")
        assertEquals(2, completedJob.gamesProcessed)

        val account = chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", "hikaru")
        assertNotNull(account)

        val occurrences = positionOccurrenceRepository.findByChessAccountIdAndPlayerColor(account.id, "WHITE")
        assertFalse(occurrences.isEmpty(), "Position occurrences should be populated")

        val stats = userPositionStatsRepository.findByChessAccountIdAndPlayerColor(account.id, "WHITE")
        assertFalse(stats.isEmpty(), "UserPositionStats should be updated for account")

        assertEquals("COMPLETED", completedJob.status)
        assertEquals("NOT_STARTED", completedJob.analysisStatus, "Import must not start engine analysis")
        assertNull(completedJob.workerToken, "Completed import must release its worker lease")
        verifyNoInteractions(engineAnalysisOrchestrator)
    }

    @Test
    fun `created import jobs expose durable analysis MultiPV configuration`() {
        val request =
            objectMapper.readValue(
                """{"username":"multi-pv-player","platform":"CHESS_COM","timeControls":["BLITZ"],"playerColor":"BOTH","multiPv":1}""",
                ImportGamesRequest::class.java,
            )

        val job = gameImportService.createImportJob(request)

        val analysisMultiPv =
            requireNotNull(AsyncJob::class.memberProperties.singleOrNull { it.name == "analysisMultiPv" }) {
                "AsyncJob must retain the requested MultiPV value across repository reload"
            }
        assertEquals(1, analysisMultiPv.get(job))
        val reloaded = assertNotNull(asyncJobRepository.findById(job.id).orElse(null))
        assertEquals(1, analysisMultiPv.get(reloaded))
        transactionTemplate.executeWithoutResult {
            reloaded.status = "FAILED"
            asyncJobRepository.save(reloaded)
        }
    }

    @Test
    fun `Black import preserves raw White result contract and persists Black occurrences`() {
        val archiveUrl = "https://api.chess.com/pub/player/blackaccount/games/2024/03"
        val pgn =
            """
            [Event "Live Chess"]
            [Site "Chess.com"]
            [Date "2024.03.01"]
            [White "white-opponent"]
            [Black "blackaccount"]
            [Result "1-0"]

            1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0
            """.trimIndent()
        whenever(chessComClient.fetchArchiveUrls("blackaccount")).thenReturn(listOf(archiveUrl))
        whenever(chessComClient.fetchMonthlyGames(archiveUrl)).thenReturn(
            listOf(
                mapOf(
                    "url" to "https://www.chess.com/game/live/black-contract",
                    "pgn" to pgn,
                    "time_class" to "blitz",
                    "rules" to "chess",
                    "end_time" to 1709251200L,
                    "white" to mapOf("username" to "white-opponent", "result" to "win"),
                    "black" to mapOf("username" to "blackaccount", "result" to "checkmated"),
                ),
            ),
        )
        val request =
            ImportGamesRequest(
                username = "blackaccount",
                platform = Platform.CHESS_COM,
                timeControls = listOf(com.chessprobe.domain.TimeControl.BLITZ),
                playerColor = PlayerColor.BLACK,
            )

        val job = gameImportService.createImportJob(request)
        gameImportService.executeImportJob(job.id, request)
        val completed = awaitTerminalJob(job.id)

        assertEquals("COMPLETED", completed.status, "failureReason=${completed.failureReason}")
        assertEquals(1, completed.gamesImported)
        val persisted =
            gameRepository.findAll().single {
                it.platformGameId == "https://www.chess.com/game/live/black-contract"
            }
        assertEquals("win", persisted.result, "Game.result must remain the raw White-side Chess.com token")
        assertEquals("white-opponent", persisted.whiteUsername)
        assertEquals("blackaccount", persisted.blackUsername)

        val account = chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", "blackaccount")
        assertNotNull(account)
        val blackOccurrences = positionOccurrenceRepository.findByChessAccountIdAndPlayerColor(account.id, "BLACK")
        assertFalse(blackOccurrences.isEmpty())
        assertEquals(0, positionOccurrenceRepository.findByChessAccountIdAndPlayerColor(account.id, "WHITE").size)
        assertEquals(true, blackOccurrences.all { it.game.id == persisted.id && it.playerColor == "BLACK" })
    }
}
