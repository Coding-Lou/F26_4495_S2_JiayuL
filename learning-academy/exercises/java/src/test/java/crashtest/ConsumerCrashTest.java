package crashtest;

import crashtest.CrashKit.CrashPoint;
import crashtest.CrashKit.Mode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Timeout(10)
class ConsumerCrashTest {

    private static final int N = 5;

    @ParameterizedTest
    @EnumSource(value = CrashPoint.class, names = {"BEFORE_FIRST_WRITE", "BETWEEN_WRITES", "AFTER_SECOND_WRITE"})
    void theSafeConsumerSurvivesACrashAtEveryPointAndEveryMessage(CrashPoint point) {
        for (int index = 0; index < N; index++) {
            CrashScenario.Report r = CrashScenario.run(Mode.SAFE, point, index, N);
            assertThat(r.crashed()).isTrue();
            assertThatCode(() -> CrashAssertions.verifyExactlyOnceEffect(r, N)).doesNotThrowAnyException();
        }
    }

    @Test
    void aCrashBetweenEffectAndCommitIsRedeliveredAndAbsorbedByTheInbox() {
        CrashScenario.Report r = CrashScenario.run(Mode.SAFE, CrashPoint.BETWEEN_WRITES, 2, N);
        assertThat(r.duplicatesSeen()).as("message 2 was delivered again after the restart").isEqualTo(1);
        assertThat(r.effectsPerMessage().get("msg-2")).isEqualTo(1);
        assertThat(r.committedOffset()).isEqualTo(N);
    }

    @Test
    void aCrashBeforeTheFirstWriteLeavesNothingToDeduplicate() {
        CrashScenario.Report r = CrashScenario.run(Mode.SAFE, CrashPoint.BEFORE_FIRST_WRITE, 2, N);
        assertThat(r.duplicatesSeen()).isZero();
    }

    @Test
    void theTestCatchesALostMessageWhenTheOffsetIsCommittedFirst() {
        CrashScenario.Report r = CrashScenario.run(Mode.COMMIT_FIRST, CrashPoint.BETWEEN_WRITES, 3, N);
        assertThat(r.effectsPerMessage().get("msg-3")).isZero();
        assertThatThrownBy(() -> CrashAssertions.verifyExactlyOnceEffect(r, N))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("msg-3");
    }

    @Test
    void theTestCatchesADuplicateEffectWhenThereIsNoDeduplication() {
        CrashScenario.Report r = CrashScenario.run(Mode.NO_DEDUP, CrashPoint.BETWEEN_WRITES, 1, N);
        assertThat(r.effectsPerMessage().get("msg-1")).isEqualTo(2);
        assertThatThrownBy(() -> CrashAssertions.verifyExactlyOnceEffect(r, N))
                .isInstanceOf(AssertionError.class)
                .hasMessageContaining("msg-1");
    }

    @Test
    void aRunWhoseFaultNeverFiredIsRejected() {
        CrashScenario.Report noFault = CrashScenario.run(Mode.SAFE, CrashPoint.NONE, 0, N);
        assertThat(noFault.crashed()).isFalse();
        assertThatThrownBy(() -> CrashAssertions.verifyExactlyOnceEffect(noFault, N)).isInstanceOf(AssertionError.class);

        CrashScenario.Report outOfRange = CrashScenario.run(Mode.SAFE, CrashPoint.BETWEEN_WRITES, N + 10, N);
        assertThat(outOfRange.crashed()).isFalse();
        assertThatThrownBy(() -> CrashAssertions.verifyExactlyOnceEffect(outOfRange, N)).isInstanceOf(AssertionError.class);
    }

    @Test
    void theBuggyModesLookFineWhenNothingCrashesWhichIsWhyTheCrashMatters() {
        // Without the fault, both bugs produce perfect results: only fault injection exposes them.
        for (Mode buggy : new Mode[]{Mode.COMMIT_FIRST, Mode.NO_DEDUP}) {
            CrashScenario.Report r = CrashScenario.run(buggy, CrashPoint.NONE, 0, N);
            assertThat(r.effectsPerMessage().values()).containsOnly(1);
            assertThat(r.committedOffset()).isEqualTo(N);
        }
    }
}
