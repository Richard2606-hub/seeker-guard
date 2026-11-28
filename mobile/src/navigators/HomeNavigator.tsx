import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import React from "react";
import { TopBar } from "../components/top-bar/top-bar-feature";
import { HomeScreen } from "../screens/HomeScreen";
import MaterialCommunityIcon from "@expo/vector-icons/MaterialCommunityIcons";
import GuardScreen from "../screens/GuardScreen";

const Tab = createBottomTabNavigator();

/**
 * Bottom tabs: SeekerGuard first (the vault + agent), then the template's wallet/account screen.
 */
export function HomeNavigator() {
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        header: () => <TopBar />,
        tabBarIcon: ({ focused, color, size }) => {
          switch (route.name) {
            case "Guard":
              return (
                <MaterialCommunityIcon
                  name={focused ? "shield-check" : "shield-check-outline"}
                  size={size}
                  color={color}
                />
              );
            case "Wallet":
              return (
                <MaterialCommunityIcon
                  name={focused ? "wallet" : "wallet-outline"}
                  size={size}
                  color={color}
                />
              );
          }
        },
      })}
    >
      <Tab.Screen name="Guard" component={GuardScreen} />
      <Tab.Screen name="Wallet" component={HomeScreen} />
    </Tab.Navigator>
  );
}
