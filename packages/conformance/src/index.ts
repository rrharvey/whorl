/**
 * The kit that qualifies a storage driver.
 *
 * The framework's correctness rests on the driver telling the truth about
 * durability and about epochs. This suite is how a driver earns that trust, and
 * the reference driver passes the same one a third-party driver has to.
 *
 * It is written as its own package on purpose. The implementation plan asks for
 * the kit to be a separate track from any driver, so it takes a factory and
 * knows nothing else.
 *
 * There are two suites. `runDriverConformance` is the contract, case by case.
 * `runCrashConformance` kills a child process partway through writing and
 * checks what survived, so it runs only against a driver whose storage
 * outlives a process.
 *
 * @packageDocumentation
 */

export { runCrashConformance, type CrashTarget } from './crash.js'
export { readAll, runDriverConformance, type DriverFactory } from './suite.js'
