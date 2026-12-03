package com.chessprobe.service.clustering

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.Game
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.dto.ErrorRates
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.GameOutcomeNormalizer
import com.chessprobe.service.PgnHeaderTagReader
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.Instant
import java.util.UUID

class CommunityWeaknessServiceTest {
    private val decisionTimingPolicy = DecisionTimingPolicy()
    private val communityWeaknessService =
        CommunityWeaknessService(decisionTimingPolicy, GameOutcomeNormalizer(PgnHeaderTagReader()), minCommunitySize = 10)

    @Test
    fun `profileCommunity returns null when cluster size is below minimum threshold`() {
        val cluster = createCluster(size = 9)
        val game = createGame(timeControl = "RAPID")
        val pos = createPosition()
        val occurrences = listOf(createOccurrence(game, pos))

        val result = communityWeaknessService.profileCommunity(cluster, occurrences, emptyMap(), "player")
        assertNull(result)
    }

    @Test
    fun `profileCommunity returns null when member occurrences list is empty`() {
        val cluster = createCluster(size = 10)

        val result = communityWeaknessService.profileCommunity(cluster, emptyList(), emptyMap(), "player")
        assertNull(result)
    }

    @Test
    fun `profileCommunity classifies as SINGLE_GAME_PATTERN when all occurrences are from one game`() {
        val cluster = createCluster(size = 10)
        val game = createGame(timeControl = "BLITZ")
        val occurrences = (1..10).map { ply -> createOccurrence(game, createPosition(), plyNumber = ply) }

        val result = communityWeaknessService.profileCommunity(cluster, occurrences, emptyMap(), "player")
        assertNotNull(result)
        assertEquals(CommunityPatternClassification.SINGLE_GAME_PATTERN, result!!.classification)
        assertEquals(1, result.distinctGamesCount)
    }

    @Test
    fun `profileCommunity classifies as RECURRING_WEAKNESS when occurrences span two or more games`() {
        val cluster = createCluster(size = 12)
        val game1 = createGame(timeControl = "BLITZ")
        val game2 = createGame(timeControl = "BLITZ")
        val occ1 = createOccurrence(game1, createPosition(), plyNumber = 1)
        val occ2 = createOccurrence(game2, createPosition(), plyNumber = 3)
        val occurrences = listOf(occ1, occ2)

        val result = communityWeaknessService.profileCommunity(cluster, occurrences, emptyMap(), "player")
        assertNotNull(result)
        assertEquals(CommunityPatternClassification.RECURRING_WEAKNESS, result!!.classification)
        assertEquals(2, result.distinctGamesCount)
    }

    @Test
    fun `profileCommunity computes four orthogonal dimensions accurately`() {
        val cluster = createCluster(size = 15)
        val gameBlitz1 = createGame(timeControl = "BLITZ")
        val gameBlitz2 = createGame(timeControl = "BLITZ")
        val gameRapid = createGame(timeControl = "RAPID")
        val gameUnknown = createGame(timeControl = null)

        val pos = createPosition()

        // 1. Critical blunder in Blitz with Critical decision time (e.g. 65,000ms in blitz >= 60s)
        val occ1 = createOccurrence(gameBlitz1, pos, plyNumber = 1, decisionTimeMs = 65_000L)
        // 2. Significant mistake in Blitz with Minor decision time (e.g. 20,000ms in blitz: 15s..30s)
        val occ2 = createOccurrence(gameBlitz1, pos, plyNumber = 3, decisionTimeMs = 20_000L)
        // 3. Minor inaccuracy in Rapid with Significant decision time (e.g. 80,000ms in rapid: 60s..120s)
        val occ3 = createOccurrence(gameRapid, pos, plyNumber = 5, decisionTimeMs = 80_000L)
        // 4. No concern in Blitz without decision time (null)
        val occ4 = createOccurrence(gameBlitz2, pos, plyNumber = 7, decisionTimeMs = null)
        // 5. No concern with unknown game format (null timeControl)
        val occ5 = createOccurrence(gameUnknown, pos, plyNumber = 9, decisionTimeMs = 1_000L)

        val occurrences = listOf(occ1, occ2, occ3, occ4, occ5)
        val evaluations =
            mapOf(
                occ1.id to 3.50,
                occ2.id to 1.80,
                occ3.id to 0.90,
                occ4.id to 0.40,
                occ5.id to null,
            )

        val profile = communityWeaknessService.profileCommunity(cluster, occurrences, evaluations, "player")
        assertNotNull(profile)
        val p = profile!!

        assertEquals(15, p.memberPositionCount)
        assertEquals(5, p.totalOccurrences)
        assertEquals(4, p.distinctGamesCount)
        assertEquals(CommunityPatternClassification.RECURRING_WEAKNESS, p.classification)

        // Dimension 1: counts per severity; percentages over the evaluated occurrences only
        assertEquals(2, p.evalLossDistribution[EvaluationLossSeverity.BLUNDER])
        assertEquals(1, p.evalLossDistribution[EvaluationLossSeverity.MISTAKE])
        assertEquals(1, p.evalLossDistribution[EvaluationLossSeverity.INACCURACY])
        assertEquals(0, p.evalLossDistribution[EvaluationLossSeverity.NO_CONCERN])
        assertEquals(1, p.evalLossDistribution[EvaluationLossSeverity.UNEVALUATED])
        assertEquals(
            mapOf(
                EvaluationLossSeverity.NO_CONCERN to 0.0,
                EvaluationLossSeverity.INACCURACY to 25.0,
                EvaluationLossSeverity.MISTAKE to 25.0,
                EvaluationLossSeverity.BLUNDER to 50.0,
            ),
            p.evalLossPercentages,
        )

        // Dimension 2: evaluated counts, rates and the mean over errors
        assertEquals(4, p.evaluatedOccurrences)
        assertEquals(1, p.unevaluatedOccurrences)
        assertEquals(4, p.mistakeCount)
        assertEquals(ErrorRates(inaccuracy = 25.0, mistake = 25.0, blunder = 50.0), p.rates)
        assertEquals(1.65, p.meanMistakeLoss)
        assertEquals(EvaluationLossSeverity.BLUNDER, p.criticality)

        // Dimension 3: average think time per known time control, clock readings only
        assertEquals(listOf(TimeControl.RAPID, TimeControl.BLITZ), p.timeControlDecisionStats.map { it.timeControl })

        // Dimension 4: Format breakdown
        assertEquals(3, p.formatBreakdown["BLITZ"])
        assertEquals(1, p.formatBreakdown["RAPID"])
        assertEquals(1, p.formatBreakdown["UNKNOWN"])
    }

    @Test
    fun `profileCommunity guards against zero evaluated occurrences when all moves are unevaluated`() {
        val cluster = createCluster(size = 10)
        val game1 = createGame(timeControl = "BLITZ")
        val game2 = createGame(timeControl = "BLITZ")
        val occ1 = createOccurrence(game1, createPosition(), plyNumber = 1)
        val occ2 = createOccurrence(game2, createPosition(), plyNumber = 3)
        val occurrences = listOf(occ1, occ2)

        // All evaluations null
        val evaluations = mapOf<UUID, Double?>(occ1.id to null, occ2.id to null)

        val profile = communityWeaknessService.profileCommunity(cluster, occurrences, evaluations, "player")
        assertNotNull(profile)
        val p = profile!!

        assertEquals(0, p.evaluatedOccurrences)
        assertEquals(2, p.unevaluatedOccurrences)
        assertEquals(0, p.mistakeCount)
        assertEquals(2, p.evalLossDistribution[EvaluationLossSeverity.UNEVALUATED])
        assertNull(p.rates)
        assertNull(p.evalLossPercentages)
        assertNull(p.meanMistakeLoss)
        assertNull(p.criticality)
    }

    @Test
    fun `profileCommunity bands 1_0 as MISTAKE and 2_2 as BLUNDER`() {
        val game = createGame(timeControl = "BLITZ")
        val occ1 = createOccurrence(game, createPosition(), plyNumber = 1)
        val occ2 = createOccurrence(game, createPosition(), plyNumber = 3)

        val p =
            communityWeaknessService.profileCommunity(
                createCluster(size = 10),
                listOf(occ1, occ2),
                mapOf(occ1.id to 1.0, occ2.id to 2.2),
                "player",
            )!!

        assertEquals(1, p.evalLossDistribution[EvaluationLossSeverity.MISTAKE])
        assertEquals(1, p.evalLossDistribution[EvaluationLossSeverity.BLUNDER])
    }

    private fun profileOf(vararg losses: Double): CommunityWeaknessProfile {
        val game = createGame(timeControl = "BLITZ")
        val occurrences = losses.indices.map { createOccurrence(game, createPosition(), plyNumber = it) }
        val byOccurrence = occurrences.mapIndexed { i, occ -> occ.id to losses[i] }.toMap()
        return communityWeaknessService.profileCommunity(createCluster(size = 10), occurrences, byOccurrence, "player")!!
    }

    @Test
    fun `losses exactly on 0_30, 0_80 and 1_50 fall in the upper band and are errors`() {
        val p = profileOf(0.29, 0.30, 0.80, 1.50)

        assertEquals(3, p.mistakeCount)
        assertEquals(ErrorRates(inaccuracy = 25.0, mistake = 25.0, blunder = 25.0), p.rates)
    }

    @Test
    fun `a mean of exactly 0_80 or 1_50 is classified in the upper band`() {
        assertEquals(0.80, profileOf(0.70, 0.90, 0.0).meanMistakeLoss)
        assertEquals(EvaluationLossSeverity.MISTAKE, profileOf(0.70, 0.90).criticality)
        assertEquals(EvaluationLossSeverity.BLUNDER, profileOf(1.40, 1.60).criticality)
        assertEquals(EvaluationLossSeverity.INACCURACY, profileOf(0.30, 0.30).criticality)
    }

    @Test
    fun `a cluster with only good moves has no mean loss`() {
        val p = profileOf(0.0, 0.29)

        assertNull(p.meanMistakeLoss)
        assertNull(p.criticality)
        assertEquals(100.0, p.evalLossPercentages!![EvaluationLossSeverity.NO_CONCERN])
    }

    private fun createCluster(size: Int): PositionCluster =
        PositionCluster(
            id = UUID.randomUUID(),
            snapshotId = UUID.randomUUID(),
            clusterIndex = 0,
            size = size,
            centroidVector = "{}",
            createdAt = Instant.now(),
        )

    private fun createGame(timeControl: String?): Game =
        Game(
            id = UUID.randomUUID(),
            chessAccount = ChessAccount(platform = "CHESS_COM", username = "player"),
            platformGameId = UUID.randomUUID().toString(),
            pgn = "1. e4 e5",
            timeControl = timeControl,
            playedAt = Instant.now(),
        )

    private fun createPosition(): Position =
        Position(
            id = UUID.randomUUID(),
            hash = UUID.randomUUID().toString(),
            fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            createdAt = Instant.now(),
        )

    private fun createOccurrence(
        game: Game,
        position: Position,
        plyNumber: Int = 1,
        decisionTimeMs: Long? = null,
    ): PositionOccurrence =
        PositionOccurrence(
            id = UUID.randomUUID(),
            game = game,
            position = position,
            chessAccount = game.chessAccount,
            plyNumber = plyNumber,
            movePlayed = "e4",
            playerColor = "WHITE",
            decisionTimeMs = decisionTimeMs,
            remainingClockMs = null,
            createdAt = Instant.now(),
        )
}
