package com.chessprobe.service

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.MoveEvaluation
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.WeaknessAggregation
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.testsupport.WeaknessCalculationTestUtils.mockGame
import com.chessprobe.testsupport.WeaknessCalculationTestUtils.setupDefaultServiceMocks
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.api.extension.ExtendWith
import org.mockito.InjectMocks
import org.mockito.Mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.mockito.junit.jupiter.MockitoExtension
import org.mockito.kotlin.any
import org.mockito.kotlin.eq
import org.mockito.kotlin.whenever
import java.util.UUID

@ExtendWith(MockitoExtension::class)
class WeaknessCalculationAccountSelectionTest {
    @Mock
    private lateinit var chessAccountRepository: ChessAccountRepository

    @Mock
    private lateinit var positionOccurrenceRepository: PositionOccurrenceRepository

    @Mock
    private lateinit var engineAnalysisRepository: EngineAnalysisRepository

    @Mock
    private lateinit var practicalEvidenceService: PracticalEvidenceService

    @Mock
    private lateinit var weaknessPriorityPolicy: WeaknessPriorityPolicy

    @Mock
    private lateinit var accountOwnershipService: AccountOwnershipService

    @InjectMocks
    private lateinit var weaknessCalculationService: WeaknessCalculationService

    @BeforeEach
    fun defaultPracticalFallback() {
        setupDefaultServiceMocks(
            weaknessCalculationService,
            practicalEvidenceService,
            weaknessPriorityPolicy,
        )
    }

    @Test
    fun `test WeaknessResponse DTO does not expose scheduledScore field`() {
        val fields = com.chessprobe.dto.WeaknessResponse::class.java.declaredFields.map { it.name }
        assertFalse(fields.contains("scheduledScore"), "WeaknessResponse should not expose scheduledScore")
    }

    @Test
    fun `test getWeaknesses throws AccountSelectionRequiredException when principal is present without accountId`() {
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
        whenever(accountOwnershipService.resolvePrivateRead(Platform.CHESS_COM, "nathan", principal))
            .thenThrow(AccountSelectionRequiredException("Multiple accounts found"))

        assertThrows<AccountSelectionRequiredException> {
            weaknessCalculationService.getWeaknesses(
                platform = Platform.CHESS_COM,
                username = "nathan",
                playerColor = PlayerColor.WHITE,
                principal = principal,
                accountId = null,
            )
        }
        verify(accountOwnershipService).resolvePrivateRead(Platform.CHESS_COM, "nathan", principal)
        verify(chessAccountRepository, never()).findByPlatformAndUsernameIgnoreCase(any(), any())
    }

    @Test
    fun `test getWeaknesses delegates to resolveSharedAccount when accountId is provided`() {
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
        val accountId = UUID.randomUUID()
        val account = ChessAccount(id = accountId, platform = "CHESS_COM", username = "nathan")

        whenever(accountOwnershipService.resolveSharedAccount(accountId, principal)).thenReturn(account)
        `when`(
            positionOccurrenceRepository.findWeaknessAggregations(
                chessAccountId = accountId,
                playerColor = "WHITE",
                minEvalLoss = WeaknessCalculationService.DEFAULT_MIN_EVAL_LOSS,
                minTimesReached = WeaknessCalculationService.DEFAULT_MIN_TIMES_REACHED,
                minMistakeCount = WeaknessCalculationService.DEFAULT_MIN_MISTAKE_COUNT.toLong(),
            ),
        ).thenReturn(emptyList())

        val result =
            weaknessCalculationService.getWeaknesses(
                platform = Platform.CHESS_COM,
                username = "nathan",
                playerColor = PlayerColor.WHITE,
                principal = principal,
                accountId = accountId,
            )
        assertTrue(result.isEmpty())
        verify(accountOwnershipService).resolveSharedAccount(accountId, principal)
        verify(chessAccountRepository, never()).findByPlatformAndUsernameIgnoreCase(any(), any())
    }

    private fun setupDualColorPositionOccurrences(
        account: ChessAccount,
        position: Position,
    ) {
        setupDualColorOccurrences(account, position)
        setupDualColorAnalysisAndAggregations(account, position)
    }

    private fun setupDualColorOccurrences(
        account: ChessAccount,
        position: Position,
    ) {
        val occWhite =
            (1..5).map {
                PositionOccurrence(
                    game = mockGame(),
                    position = position,
                    chessAccount = account,
                    plyNumber = 1,
                    movePlayed = "e4",
                    playerColor = "WHITE",
                )
            }
        val occBlack =
            (1..5).map {
                PositionOccurrence(
                    game = mockGame(),
                    position = position,
                    chessAccount = account,
                    plyNumber = 1,
                    movePlayed = "e4",
                    playerColor = "BLACK",
                )
            }
        `when`(
            positionOccurrenceRepository.findByChessAccountIdAndPlayerColorOrBothAndPositionIdIn(
                eq(account.id),
                eq("BOTH"),
                eq(setOf(position.id)),
            ),
        ).thenReturn(occWhite + occBlack)
    }

    private fun setupDualColorAnalysisAndAggregations(
        account: ChessAccount,
        position: Position,
    ) {
        val analysis = EngineAnalysis(position = position, depth = 16, baselineEvalCp = 100, bestMove = "e4", bestMoveEvalCp = 100)
        analysis.moveEvaluations.add(MoveEvaluation(engineAnalysis = analysis, move = "e4", evalCp = -50, evalLossFromBest = 1.5))
        `when`(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(setOf(position.id))).thenReturn(listOf(analysis))

        val aggWhite = createDualColorAggregation(position, "WHITE")
        val aggBlack = createDualColorAggregation(position, "BLACK")
        `when`(
            positionOccurrenceRepository.findWeaknessAggregations(
                chessAccountId = account.id,
                playerColor = "BOTH",
                minEvalLoss = WeaknessCalculationService.DEFAULT_MIN_EVAL_LOSS,
                minTimesReached = WeaknessCalculationService.DEFAULT_MIN_TIMES_REACHED,
                minMistakeCount = WeaknessCalculationService.DEFAULT_MIN_MISTAKE_COUNT.toLong(),
            ),
        ).thenReturn(listOf(aggWhite, aggBlack))
    }

    private fun createDualColorAggregation(
        position: Position,
        color: String,
    ): WeaknessAggregation =
        WeaknessAggregation(
            positionId = position.id,
            fen = position.fen,
            playerColor = color,
            timesReached = 5,
            bestMove = "e4",
            baselineEvalCp = 100,
            mistakeCount = 5,
            averageLoss = 1.5,
            rawTotalLoss = 7.5,
        )

    @Test
    fun `test dual-color tie breaking orders by playerColor ascending in a cost-ordered listing`() {
        val account = ChessAccount(platform = "CHESS_COM", username = "nathan")
        val position = Position(id = UUID.randomUUID(), hash = "dual_pos_hash", fen = "dual_pos_fen")
        `when`(chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", "nathan")).thenReturn(account)
        setupDualColorPositionOccurrences(account, position)

        val weaknesses =
            weaknessCalculationService.getWeaknesses(
                platform = Platform.CHESS_COM,
                username = "nathan",
                playerColor = PlayerColor.BOTH,
                principal = null,
                accountId = null,
            )
        assertDualColorOrdering(weaknesses)
    }

    private fun assertDualColorOrdering(weaknesses: List<com.chessprobe.dto.WeaknessResponse>) {
        assertEquals(2, weaknesses.size)
        assertEquals(weaknesses[0].positionId, weaknesses[1].positionId)
        assertEquals(weaknesses[0].priority, weaknesses[1].priority)
        assertEquals(weaknesses[0].recommendationPriority, weaknesses[1].recommendationPriority)
        assertEquals("BLACK", weaknesses[0].playerColor)
        assertEquals("WHITE", weaknesses[1].playerColor)
    }
}
