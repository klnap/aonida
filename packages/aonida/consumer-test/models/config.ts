import Atlas from './atlas.js'
import Exhibits from './exhibits.js'
import { Config, Module } from 'aonida'
import Article from './article.js'
import Category from './category.js'
import Reviewer from './reviewer.js'
import Settings from './settings.js'
import Inventory from './inventory.js'
import Customers from './customers.js'
import Addresses from './addresses.js'
import Reservations from './reservations.js'

export default Config({
  database: { url: 'postgresql://localhost/offline' },
  models: [Exhibits, Article, Category, Settings, Inventory, Customers, Reservations, Addresses],
  modules: [Atlas, Module({ name: 'review', models: [Reviewer] })],
  defaults: {
    model: {
      timestamps: true, localization: false,
      lifecycle: { drafts: false, revisions: false, actions: { delete: false } },
    },
  },
})
