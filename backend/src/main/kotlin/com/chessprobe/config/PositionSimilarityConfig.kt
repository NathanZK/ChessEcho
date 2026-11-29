package com.chessprobe.config

import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.PositionSimilarityScorer
import com.chessprobe.similarity.PositionTokenExtractor
import com.chessprobe.similarity.RelationalPawnTokenExtractor
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration

/**
 * Registers the stateless position-similarity components as singletons: the relational pawn token
 * extractor (as the [PositionTokenExtractor]), the [PositionSimilarityScorer] and the
 * [DynamicTacticalScorer].
 */
@Configuration
class PositionSimilarityConfig {
    @Bean
    fun positionTokenExtractor(): PositionTokenExtractor = RelationalPawnTokenExtractor()

    @Bean
    fun positionSimilarityScorer(): PositionSimilarityScorer = PositionSimilarityScorer()

    @Bean
    fun dynamicTacticalScorer(): DynamicTacticalScorer = DynamicTacticalScorer()
}
