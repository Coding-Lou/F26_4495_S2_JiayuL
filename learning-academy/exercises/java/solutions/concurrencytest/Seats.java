package concurrencytest;

/** GIVEN: a seat store with a test hook that runs between "read the count" and "write the count". */
public interface Seats {

    boolean reserve(String user);

    /** Installs a hook called inside reserve(), after the read and before the write. */
    void setPauseHook(Runnable hook);

    int holders();

    int available();
}
