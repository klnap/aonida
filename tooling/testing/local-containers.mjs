import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { RedisContainer } from '@testcontainers/redis'

// Testcontainers assigns dynamic ports but leaves the Docker bind address unspecified.
function loopback(Container) {
  return class extends Container {
    async beforeContainerCreated() {
      await super.beforeContainerCreated?.()
      const bindings = Object.values(this.hostConfig.PortBindings).flat()
      if (!bindings.length) throw new Error('Expected a published test service')
      for (const binding of bindings) binding.HostIp = '127.0.0.1'
    }

    async containerStarting(inspect, reused) {
      const bindings = Object.values(inspect.ports).flat()
      if (!bindings.length || bindings.some(binding => binding.hostIp !== '127.0.0.1' || !binding.hostPort))
        throw new Error('Expected loopback-only test service ports')
      await super.containerStarting?.(inspect, reused)
    }
  }
}

export const LocalPostgres = loopback(PostgreSqlContainer)
export const LocalRedis = loopback(RedisContainer)
