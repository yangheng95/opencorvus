import { createNativeDriver, disposeNativeDriver } from "../../src/computer-use/backend"

const { driver } = await createNativeDriver()
try {
  process.stdout.write(JSON.stringify({
    version: (await driver.metadata()).driverVersion,
    available: driver.isAvailable(),
  }))
} finally {
  await disposeNativeDriver(driver)
}
