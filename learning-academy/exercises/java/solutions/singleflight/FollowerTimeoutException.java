package singleflight;

/** A follower stopped waiting for the leader. The leader's work continues for everybody else. */
public final class FollowerTimeoutException extends RuntimeException {
    public FollowerTimeoutException(String message) {
        super(message);
    }
}
